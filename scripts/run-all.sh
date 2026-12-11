#!/usr/bin/env bash
# The full measurement, in the order we ran it. Runs are interleaved so the three
# computes see the same time of day. About 2.5 hours.
set -euo pipefail
cd "$(dirname "$0")/.."
spike() { node --no-warnings scripts/03-spike.mjs "$@"; }

# 1. Hot workload: a CPU-bound spike on cached rows.
for i in 1 2 3 4 5; do
  spike --compute=auto --workload=hot --label="r$i"
  if [ "$i" -le 3 ]; then
    spike --compute=fixed-025 --workload=hot --tail=0 --label="r$i"
    spike --compute=fixed-4 --workload=hot --tail=0 --label="r$i"
  fi
done
node scripts/04-ctl.mjs suspend fixed-025

# 2. Wide workload from a cold cache: restart each compute first.
for i in 1 2 3; do
  node scripts/04-ctl.mjs restart auto
  spike --compute=auto --workload=wide --label="r$i"
  node scripts/04-ctl.mjs restart fixed-4
  spike --compute=fixed-4 --workload=wide --tail=0 --label="r$i"
done
node scripts/04-ctl.mjs suspend fixed-4
