# neon-autoscaler

The Neon autoscaler under a sudden load spike, measured: seconds from the spike
to more CU, query latency during the ramp against fixed-size computes, how long
the compute stays big after the load stops, the Local File Cache warm-up after a
scale-up, and what the spike costs in CU-hours. Companion repo for the DevOps
Daily post
[The Neon Autoscaler, Measured](https://devops-daily.com/posts/neon-autoscaler-measured).

One project, three computes on the same data:

| Compute     | Branch                     | Size                    |
| ----------- | -------------------------- | ----------------------- |
| `auto`      | main                       | autoscaling 0.25 to 4 CU |
| `fixed-025` | `fixed-025`, child of main | fixed 0.25 CU           |
| `fixed-4`   | `fixed-4`, child of main   | fixed 4 CU              |

Scale to zero is off on all three (`suspend_timeout_seconds: -1`), so the cache
survives between runs unless a script restarts the compute. The data is a
pgbench-style `accounts` table (`sql/schema.sql`): 16 million rows, 2,050 MB of
heap and a 343 MB primary key index.

| Script | What it does |
| --- | --- |
| `01-create.mjs` | Creates the project (`aws-eu-central-1`, Postgres 17) with the autoscaling compute |
| `02-load-data.mjs` | Generates the 16M rows server side, then creates the two fixed-size branches |
| `03-spike.mjs` | One run: 30 s baseline (1 client, a query every 250 ms), 240 s spike (32 clients, back to back), then a tail with no load until the compute is back at 0.25 CU for 30 s |
| `04-ctl.mjs` | Suspend or restart a compute, or change its autoscaling range |
| `05-report.mjs` | Medians and ranges across runs, written to `results/summary.json` |
| `06-fresh-branch.mjs` | Create or delete a branch with a new fixed-size compute (an empty cache) |
| `run-all.sh` | The main measurement, in the order we ran it |
| `run-extra.sh` | Follow-up runs (see below) |
| `watch.mjs` | Prints a compute's size every 5 s |
| `99-cleanup.mjs` | Deletes the project |

## Workloads

Every query is
`SELECT count(*), sum(abalance) FROM accounts WHERE aid BETWEEN $1 AND $1 + 49999`.

- `hot`: ranges inside the first 400,000 rows (about 50 MB). Always cached, so
  the spike is CPU-bound.
- `wide`: ranges anywhere in the table. Each run restarts the compute first, so
  it starts with a cold Local File Cache.

## Reading the compute size

`num_cpus()` from `neon_utils` rounds up to whole CPUs, so it cannot tell 0.25
from 1 CU. The probe also reads `neon.file_cache_size_limit`, which the
vm-monitor resizes with every scaling step. The values we saw:

| CU | `num_cpus()` | `neon.file_cache_size_limit` |
| --- | --- | --- |
| 0.25 | 1 | 607MB |
| 0.5 | 1 | 1461MB |
| each further 0.25 | | +768MB |
| 4 | 4 | 12213MB |

`05-report.mjs` converts the limit to CU with that table. A fixed 0.25 CU
compute showed 819MB for about 10 seconds right after it resumed; the report
reads that as 0.25 CU.

## Results (11 December 2026, aws-eu-central-1)

Medians and ranges from `results/summary.json`. Latency includes about 38 ms of
client round trip.

**Hot workload, autoscaling 0.25 to 4 CU (5 runs)**

- First step 5 to 9 s after the spike (median 8), to 2.75 CU (3.5 CU once).
  4 CU after 10 to 23 s (median 14).
- p99 336 to 356 ms before the compute reported 4 vCPUs, 98 to 99 ms after.
  Fixed 0.25 CU: about 350 ms throughout.
- After the load stopped: no change for 101 to 106 s, back at 0.25 CU after
  246 to 336 s (median 249, 4 runs; one tail window ended at 0.5 CU).
- One 240 s spike: 0.43 CU-hours from its start until back at 0.25 CU (0.40
  above the floor), 41% of it after the load stopped.

**Wide workload (2.4 GB working set)**

- Autoscaling 0.25 to 4 CU: cache hit ratio passed 90% after 59 to 72 s and 99%
  after 68 to 83 s. p50 was in seconds for the first minute, then 227 to 296 ms.
- New fixed 4 CU computes (empty cache): 90% after 35 to 46 s, then about
  157 ms p50.
- Fixed 0.25 CU: about 19% hit ratio and about 24 s per query for the whole
  spike.
- After the wide spikes the autoscaled compute held 0.5 CU from 5 minutes after
  the load stopped until the 15-minute tail ended.

**Follow-up runs (`run-extra.sh`)**

- The first fixed 4 CU compute ran the hot spike at p50 88 ms, before and after
  a restart. Two new fixed 4 CU computes ran it at 65 and 66 ms, and the
  autoscaling compute switched to fixed 4 CU at 62 ms: the gap was that one VM.
- On the warm wide workload the autoscaling compute at 4 CU stayed slower
  (227 to 296 ms p50) than every fixed 4 CU compute (155 to 163 ms), including
  itself switched to fixed. A 0.5 CU minimum, which gives the same
  `shared_buffers` (456 MB) and `max_connections` (1,802) as fixed 4 CU, gave
  217 to 259 ms.
- A restart does not empty the cache: Neon restores it. A fixed 4 CU compute
  that had read the table came back with all of it cached. The cold-cache runs
  therefore use new branches (`06-fresh-branch.mjs`).

Everything here used about 21 CU-hours by Neon's consumption API, about $4.70 at
the Scale list price ($0.222 per CU-hour, $0.106 on Launch, read on 2026-12-11).

We ran `run-extra.sh` in two parts. A sixth autoscaled hot run was dropped (see
the comment in the script), and one 0.5 CU minimum run was cut short by a
compute restart we triggered by mistake; both partial files were deleted and
that run repeated.

## Run it

```bash
npm ci
cp .env.example .secrets.env       # NEON_API_KEY and NEON_ORG_ID
node scripts/01-create.mjs
node scripts/02-load-data.mjs
scripts/run-all.sh                 # about 2.5 hours
scripts/run-extra.sh               # about 70 minutes
node scripts/05-report.mjs
node scripts/99-cleanup.mjs
```

Node.js 20.19 or newer and a Neon organization on a paid plan (a 4 CU maximum
and scale to zero turned off need one). Keys are read from `.secrets.env`, never
from the command line. Connection strings stay in `.state/` (gitignored) and are
never written to `results/`. Each result line carries a hash of the code that
produced it (`stamp`) and the commit.

Latency includes the client's round trip to the region (about 38 ms for our
client). Run the client in the same region to see the database's share alone.

## License

MIT
