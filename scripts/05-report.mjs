import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { pct, round } from "./lib/stats.mjs";

// Read results/spike-*.jsonl and write results/summary.json plus a printed digest.
//
// The compute's size comes from the Local File Cache limit the probe read every second:
// 607 MB at 0.25 CU, 1461 MB at 0.5 CU, then +768 MB for every further 0.25 CU (12213 MB at
// 4 CU). We saw only these values, and num_cpus() agreed with them at every whole step.
const cuFromLfc = (mb) => (mb <= 607 ? 0.25 : round(0.5 + Math.round((mb - 1461) / 768) * 0.25, 2));
const PRICE = { launch: 0.106, scale: 0.222 }; // USD per CU-hour, neon.com/pricing, read 2026-12-11

const med = (xs, d = 1) => round(pct(xs.filter((x) => x != null), 50), d);
const range = (xs, d = 1) => {
  const v = xs.filter((x) => x != null);
  return v.length ? { median: med(v, d), min: round(Math.min(...v), d), max: round(Math.max(...v), d), n: v.length } : null;
};

const runs = [];
for (const f of readdirSync("results").filter((f) => /^spike-.*\.jsonl$/.test(f)).sort()) {
  const lines = readFileSync(`results/${f}`, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const run = lines.find((l) => l.type === "run");
  if (!run || !lines.some((l) => l.type === "done")) continue;
  const probes = lines.filter((l) => l.type === "probe" && l.lfcLimitMb != null).map((p) => ({ ...p, cu: cuFromLfc(p.lfcLimitMb) }));
  const latency = lines.filter((l) => l.type === "latency");
  const spikeS = run.config.SPIKE_S;
  // Labels that change the setup get their own group (see scripts/run-extra.sh).
  // A restart does not empty the cache: Neon restores what the compute had cached, up to
  // its cache size. A fixed 4 CU compute that had already read the whole table starts the
  // wide run warm, so those runs are grouped apart from the one that started cold.
  const firstProbe = lines.find((l) => l.type === "probe" && l.usedChunks != null);
  const startedWarm = run.workload === "wide" && run.compute !== "auto" && firstProbe.usedChunks * 128 > 2000 * 1024; // > 2 GB cached
  const variant = /range05/.test(f)
    ? "auto-0.5-to-4"
    : /as-fixed4-warmup/.test(f)
    ? "auto-set-to-fixed-4-first-pass"
    : /as-fixed4/.test(f)
    ? "auto-set-to-fixed-4"
    : /restarted/.test(f)
      ? `${run.compute}-restarted`
      : run.workload === "wide" && run.compute !== "auto"
        ? `${run.compute.replace(/-fresh\d+$/, "")}-${startedWarm ? "warm" : "cold"}-cache`
        : run.compute.replace(/-fresh\d+$/, "-new-compute");
  const r = { file: f, compute: variant, workload: run.workload, startCachedMb: Math.round(firstProbe.usedChunks / 8), spike: run.spike, baseline: run.baseline, windows: run.windows, split: run.split, latency };

  // Size over time, and per-second cache hit ratio.
  r.series = probes.map((p) => ({ t: Math.round(p.t), cu: p.cu, cpus: p.cpus, hit: p.dh + p.dm > 0 ? round((100 * p.dh) / (p.dh + p.dm)) : null, usedMb: p.usedChunks / 8 }));

  if (run.compute === "auto") {
    const before = probes.filter((p) => p.t < 0);
    const startCu = before.length ? before[before.length - 1].cu : 0.25;
    const during = probes.filter((p) => p.t >= 0);
    const firstUp = during.find((p) => p.cu > startCu);
    const peakCu = Math.max(...during.filter((p) => p.t < spikeS).map((p) => p.cu));
    const atPeak = during.find((p) => p.cu === peakCu);
    const after = probes.filter((p) => p.t >= spikeS);
    const firstDown = after.find((p) => p.cu < peakCu);
    const backAtMin = after.find((p, i) => p.cu === startCu && after.slice(i).every((q) => q.cu === startCu));
    // CU-seconds from the spike start until the compute is back at its minimum.
    let cuSec = 0;
    let extraCuSec = 0;
    let tailCuSec = 0;
    const end = backAtMin ? backAtMin.t : (after.at(-1)?.t ?? spikeS);
    for (let i = 0; i < probes.length - 1; i++) {
      const a = probes[i];
      if (a.t < 0 || a.t >= end) continue;
      const dt = Math.min(probes[i + 1].t, end) - a.t;
      cuSec += a.cu * dt;
      if (a.t >= spikeS) tailCuSec += a.cu * dt;
      extraCuSec += (a.cu - startCu) * dt;
    }
    Object.assign(r, {
      startCu,
      firstUpS: firstUp ? round(firstUp.t) : null,
      peakCu,
      toPeakS: atPeak ? round(atPeak.t) : null,
      firstDownAfterStopS: firstDown ? round(firstDown.t - spikeS) : null,
      backAtMinAfterStopS: backAtMin ? round(backAtMin.t - spikeS) : null,
      cuHours: round(cuSec / 3600, 4),
      extraCuHours: round(extraCuSec / 3600, 4),
      tailCuHours: round(tailCuSec / 3600, 4),
      steps: during.filter((p, i, a) => i === 0 || p.cu !== a[i - 1].cu).map((p) => [round(p.t), p.cu]),
    });
  }
  if (run.workload === "wide") {
    const d = probes.filter((p) => p.t >= 0 && p.t < spikeS);
    const ratioIn = (a, b) => {
      const w = d.filter((p) => p.t >= a && p.t < b);
      const h = w.reduce((s, p) => s + p.dh, 0), m = w.reduce((s, p) => s + p.dm, 0);
      return h + m ? round((100 * h) / (h + m)) : null;
    };
    r.hitRatio = { first30: ratioIn(0, 30), s30to60: ratioIn(30, 60), s60to120: ratioIn(60, 120), last60: ratioIn(spikeS - 60, spikeS) };
    const reach = (x) => {
      const p = d.find((p, i) => i >= 4 && ratioIn(p.t - 5, p.t + 0.01) >= x);
      return p ? round(p.t) : null;
    };
    r.hitReachS = { 90: reach(90), 99: reach(99) };
  }
  runs.push(r);
}

const groups = {};
for (const r of runs) (groups[`${r.compute}/${r.workload}`] ??= []).push(r);
const out = {};
for (const [k, rs] of Object.entries(groups)) {
  const g = { runs: rs.length, files: rs.map((r) => r.file) };
  g.spikeP50 = range(rs.map((r) => r.spike.p50));
  g.spikeP99 = range(rs.map((r) => r.spike.p99));
  g.spikeQueries = range(rs.map((r) => r.spike.n));
  g.windows = rs[0].windows.map((w, i) => ({ from: w.from, to: w.to, p50: range(rs.map((r) => r.windows[i].p50)), p99: range(rs.map((r) => r.windows[i].p99)) }));
  if (rs[0].compute === "auto") {
    for (const key of ["firstUpS", "toPeakS", "peakCu", "firstDownAfterStopS", "backAtMinAfterStopS"]) g[key] = range(rs.map((r) => r[key]));
    // Only runs that got back to the minimum within the tail have a complete cost.
    const full = rs.filter((r) => r.backAtMinAfterStopS != null);
    for (const key of ["cuHours", "extraCuHours", "tailCuHours"]) g[key] = range(full.map((r) => r[key]), 4);
    g.rampP99 = range(rs.map((r) => r.split?.ramp.p99));
    g.steadyP99 = range(rs.map((r) => r.split?.steady.p99));
    g.steps = rs.map((r) => r.steps);
    const cuh = g.cuHours.median;
    g.costUsd = { launch: round(cuh * PRICE.launch, 4), scale: round(cuh * PRICE.scale, 4) };
    const ex = g.extraCuHours.median;
    g.extraCostUsd = { launch: round(ex * PRICE.launch, 4), scale: round(ex * PRICE.scale, 4) };
  }
  if (rs[0].hitRatio) {
    g.hitRatio = Object.fromEntries(Object.keys(rs[0].hitRatio).map((k2) => [k2, range(rs.map((r) => r.hitRatio[k2]))]));
    g.hitReachS = { 90: range(rs.map((r) => r.hitReachS[90])), 99: range(rs.map((r) => r.hitReachS[99])) };
  }
  // Median across runs, per second: size, cache hit ratio, latency p50/p99.
  const secs = {};
  for (const r of rs) {
    for (const p of r.series) (secs[p.t] ??= { cu: [], hit: [], p50: [], p99: [] }).cu.push(p.cu), p.hit != null && secs[p.t].hit.push(p.hit);
    for (const l of r.latency) (secs[l.t] ??= { cu: [], hit: [], p50: [], p99: [] }).p50.push(l.p50), secs[l.t].p99.push(l.p99);
  }
  g.perSecond = Object.entries(secs)
    .map(([t, v]) => ({ t: +t, cu: round(pct(v.cu, 50), 2), hit: med(v.hit), p50: med(v.p50), p99: med(v.p99) }))
    .sort((a, b) => a.t - b.t);
  out[k] = g;
}
writeFileSync("results/summary.json", JSON.stringify({ prices: PRICE, pricesReadOn: "2026-12-11", groups: out }, null, 1) + "\n");
for (const [k, g] of Object.entries(out)) {
  const { perSecond, files, steps, ...rest } = g;
  console.log(k, JSON.stringify(rest));
}
