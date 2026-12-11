#!/usr/bin/env bash
# Follow-up runs after run-all.sh:
#  - the autoscaling compute switched to a fixed 4 CU (min = max = 4), hot and wide spikes,
#    to check whether the gap to the fixed-4 branch comes from the mode or the compute;
#  - the fixed-4 compute after a restart;
#  - the wide workload on the fixed 0.25 CU compute, whose cache cannot hold the table;
#  - the wide workload on brand-new fixed 4 CU computes, for a cold-cache comparison
#    (a restart does not empty the cache: Neon restores it).
set -euo pipefail
cd "$(dirname "$0")/.."
spike() { node --no-warnings scripts/03-spike.mjs "$@"; }
node scripts/04-ctl.mjs range auto 4 4
spike --compute=auto --workload=hot --tail=0 --wait-min=0 --label=as-fixed4-r1
spike --compute=auto --workload=hot --tail=0 --wait-min=0 --label=as-fixed4-r2
# Wide twice: the first run fills the cache, the second runs on a warm one.
spike --compute=auto --workload=wide --tail=0 --wait-min=0 --label=as-fixed4-warmup
spike --compute=auto --workload=wide --tail=0 --wait-min=0 --label=as-fixed4-warm
node scripts/04-ctl.mjs range auto 0.25 4
# We also queued a sixth autoscaled hot run here and dropped it: after the wide runs the
# compute held 0.5 to 1.25 CU for its cache and did not reach 0.25 CU within the 15 minutes
# 03-spike.mjs waits for.
node scripts/04-ctl.mjs restart fixed-4
spike --compute=fixed-4 --workload=hot --tail=0 --label=restarted-r1
node scripts/04-ctl.mjs suspend fixed-4
for i in 1 2; do
  node scripts/04-ctl.mjs restart fixed-025
  spike --compute=fixed-025 --workload=wide --tail=0 --label="r$i"
done
node scripts/04-ctl.mjs suspend fixed-025
for i in 1 2; do
  node scripts/06-fresh-branch.mjs create "fixed-4-fresh$i" 4
  spike --compute="fixed-4-fresh$i" --workload=wide --tail=0 --label="r$i"
  spike --compute="fixed-4-fresh$i" --workload=hot --tail=0 --label="r$i"
  node scripts/06-fresh-branch.mjs delete "fixed-4-fresh$i"
done

# The same autoscaling compute with a 0.5 CU minimum. Neon derives max_connections, and
# from it shared_buffers, from min(max CU, 8 x min CU): 2 CU for 0.25-4, but 4 CU for
# 0.5-4, the same as a fixed 4 CU compute.
node scripts/04-ctl.mjs range auto 0.5 4
for i in 1 2 3; do
  spike --compute=auto --workload=wide --tail=0 --wait-min=0 --label="range05-r$i"
done
node scripts/04-ctl.mjs range auto 0.25 4
