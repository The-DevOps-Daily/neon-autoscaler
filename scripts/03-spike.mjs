import pg from "pg";
import { loadState } from "./lib/state.mjs";
import { resultsFile, sleep, now } from "./lib/run.mjs";
import { summary } from "./lib/stats.mjs";

// One load spike against one compute, sampled every second.
//
//   baseline  BASE_CLIENTS clients, BASE_THINK_MS apart, for BASELINE_S seconds (a quiet app)
//   spike     SPIKE_CLIENTS clients for SPIKE_S seconds (the traffic jump)
//   tail      no load for up to TAIL_S seconds, to time the scale-down
//
// A separate probe connection reads, once a second: num_cpus() from neon_utils, the
// Local File Cache size limit (the vm-monitor resizes it with the compute's memory, so
// it moves in fractional CU steps that num_cpus() rounds away), and the LFC hit counters.
//
// Workloads (each query sums a range of rows from the 16M-row accounts table):
//   hot   ranges inside the first 400k rows (~50 MB): always cached, CPU-bound
//   wide  ranges anywhere in the table (~2.4 GB): exercises the Local File Cache
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const COMPUTE = arg("compute", "auto");
const WORKLOAD = arg("workload", "hot");
const BASELINE_S = +arg("baseline", 30);
const SPIKE_S = +arg("spike", 240);
const TAIL_S = +arg("tail", 900);
const BASE_CLIENTS = +arg("base-clients", 1);
const BASE_THINK_MS = +arg("base-think", 250);
const SPIKE_CLIENTS = +arg("clients", 32);
const ROWS_PER_QUERY = +arg("range", 50000);
const LABEL = arg("label", "");

const SPAN = WORKLOAD === "hot" ? 400_000 : 16_000_000;
const SQL = "SELECT count(*), sum(abalance) FROM accounts WHERE aid BETWEEN $1 AND $1 + $2 - 1";
const s = loadState();
const target = s.computes[COMPUTE];
if (!target) throw new Error(`unknown compute ${COMPUTE}`);
const out = resultsFile(`spike-${COMPUTE}-${WORKLOAD}${LABEL ? "-" + LABEL : ""}`);

const client = async () => {
  const c = new pg.Client({ connectionString: target.uri, connectionTimeoutMillis: 30000 });
  await c.connect();
  return c;
};

// Probe.
const probe = await client();
const PROBE_SQL = `SELECT num_cpus() AS cpus,
  (pg_size_bytes(current_setting('neon.file_cache_size_limit')) / 1048576)::int AS lfc_limit_mb,
  f.file_cache_hits AS hits, f.file_cache_misses AS misses, f.file_cache_used AS used_chunks
  FROM neon_stat_file_cache f`;
// The cache limit at 0.25 CU. Each further 0.25 CU adds 768 MB (see README).
const MIN_LFC_MB = 607;

// Settings that Neon derives from the compute's configuration, recorded with the run.
const { rows: [settings] } = await probe.query(
  "SELECT current_setting('shared_buffers') AS shared_buffers, current_setting('max_connections') AS max_connections",
);

// An autoscaling compute must start at its minimum, or the ramp is already done.
// Wait (up to 15 min) for 30 s in a row at 0.25 CU (num_cpus 1, smallest cache limit).
if (target.cu == null && arg("wait-min", "1") !== "0") {
  const w0 = now();
  let atMin = 0;
  while (atMin < 30) {
    if (now() - w0 > 900000) throw new Error("compute did not return to its minimum");
    const { rows } = await probe.query(PROBE_SQL);
    atMin = rows[0].cpus === 1 && rows[0].lfc_limit_mb <= MIN_LFC_MB ? atMin + 1 : 0;
    await sleep(1000);
  }
  console.log(`at minimum after ${((now() - w0) / 1000).toFixed(0)} s`);
}

let phase = "baseline";
const t0 = now();
const sec = () => (now() - t0) / 1000;
let spikeAt = null;
let stopAt = null;

// Per-second latency buckets, and per-phase raw latencies for percentiles.
const buckets = new Map();
const phases = { baseline: [], spike: [] };
// Every spike query as [seconds since spike start, ms], for the window percentiles.
const spikeRaw = [];
let errors = 0;

let probing = true;
const samples = [];
const probeLoop = (async () => {
  let last = null;
  while (probing) {
    const t = sec();
    const q0 = now();
    try {
      const { rows } = await probe.query(PROBE_SQL);
      const r = rows[0];
      const hits = +r.hits, misses = +r.misses;
      const d = last ? { dh: hits - last.hits, dm: misses - last.misses } : { dh: 0, dm: 0 };
      last = { hits, misses };
      samples.push({ t: +t.toFixed(2), phase, cpus: r.cpus, lfcLimitMb: r.lfc_limit_mb, usedChunks: +r.used_chunks, ...d, probeMs: +(now() - q0).toFixed(1) });
    } catch (e) {
      samples.push({ t: +t.toFixed(2), phase, error: e.message.slice(0, 120) });
    }
    const wait = 1000 - (now() - q0);
    if (wait > 0) await sleep(wait);
  }
})();

// Load workers: worker i runs while the current phase wants more than i clients.
const want = () => (phase === "baseline" ? BASE_CLIENTS : phase === "spike" ? SPIKE_CLIENTS : 0);
async function worker(i) {
  let c = null;
  while (phase !== "tail") {
    if (i >= want()) {
      await sleep(50);
      continue;
    }
    if (!c) c = await client();
    const lo = 1 + Math.floor(Math.random() * (SPAN - ROWS_PER_QUERY));
    const p = phase;
    const q0 = now();
    try {
      await c.query(SQL, [lo, ROWS_PER_QUERY]);
    } catch (e) {
      errors++;
      continue;
    }
    const ms = now() - q0;
    // Bucket by the second the query finished in, relative to the spike start.
    const b = Math.floor(sec() - (spikeAt ?? sec()));
    const key = p === "baseline" ? `b${Math.floor(sec())}` : b;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(ms);
    if (phases[p]) phases[p].push(ms);
    if (p === "spike") spikeRaw.push([sec() - spikeAt, ms]);
    if (p === "baseline") await sleep(BASE_THINK_MS);
  }
  if (c) await c.end().catch(() => {});
}

// Open the spike connections up front so connect time is not part of the spike.
const workers = Array.from({ length: SPIKE_CLIENTS }, (_, i) => worker(i));
await sleep(BASELINE_S * 1000);
spikeAt = sec();
phase = "spike";
await sleep(SPIKE_S * 1000);
phase = "tail";
stopAt = sec();
await Promise.all(workers);

// Tail: wait until the compute is back at its starting size for 30 s, or TAIL_S.
const start = samples.find((x) => x.lfcLimitMb) ?? {};
const tailStart = now();
while ((now() - tailStart) / 1000 < TAIL_S) {
  await sleep(5000);
  const recent = samples.filter((x) => x.t > sec() - 30);
  if (recent.length >= 25 && recent.every((x) => x.lfcLimitMb === start.lfcLimitMb && x.cpus === start.cpus)) break;
}
probing = false;
await probeLoop;
await probe.end();

// Latency in fixed windows after the spike starts, and split at the first second the
// compute reported its full 4 vCPUs (the ramp versus the steady state).
const inWin = (a, b) => spikeRaw.filter(([t]) => t >= a && t < b).map(([, ms]) => ms);
const windows = [[0, 10], [10, 30], [30, 60], [60, 120], [120, SPIKE_S]].map(([a, b]) => ({ from: a, to: b, ...summary(inWin(a, b)) }));
const maxCpus = Math.max(...samples.filter((x) => x.cpus).map((x) => x.cpus));
const atMax = samples.find((x) => x.t >= spikeAt && x.cpus === maxCpus);
const rampEnd = atMax ? atMax.t - spikeAt : null;
const split = rampEnd && rampEnd > 0 ? { rampEnd: +rampEnd.toFixed(1), ramp: summary(inWin(0, rampEnd)), steady: summary(inWin(rampEnd, SPIKE_S)) } : null;

const perSecond = [...buckets.entries()]
  .filter(([k]) => typeof k === "number")
  .sort((a, b) => a[0] - b[0])
  .map(([t, v]) => ({ t, ...summary(v) }));
out.write({
  type: "run",
  compute: COMPUTE,
  cu: target.cu ?? "0.25-4",
  workload: WORKLOAD,
  label: LABEL,
  settings,
  config: { BASELINE_S, SPIKE_S, TAIL_S, BASE_CLIENTS, BASE_THINK_MS, SPIKE_CLIENTS, ROWS_PER_QUERY, SPAN },
  spikeAt: +spikeAt.toFixed(2),
  stopAt: +stopAt.toFixed(2),
  errors,
  baseline: summary(phases.baseline),
  spike: summary(phases.spike),
  windows,
  split,
});
for (const p of perSecond) out.write({ type: "latency", ...p });
for (const x of samples) out.write({ type: "probe", ...x, t: +(x.t - spikeAt).toFixed(2) });
out.close();
console.log(`${out.path}: spike p50 ${summary(phases.spike).p50} ms p99 ${summary(phases.spike).p99} ms, errors ${errors}`);
