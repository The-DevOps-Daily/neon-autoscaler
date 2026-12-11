import pg from "pg";
import { loadState } from "./lib/state.mjs";

// Print the compute's size every 5 s: node scripts/watch.mjs <compute> [seconds]
const [name = "auto", secs = "60"] = process.argv.slice(2);
const c = new pg.Client({ connectionString: loadState().computes[name].uri });
await c.connect();
const end = Date.now() + +secs * 1000;
while (Date.now() < end) {
  const { rows } = await c.query(
    "SELECT now()::time(0) AS at, num_cpus() AS cpus, current_setting('neon.file_cache_size_limit') AS lfc_limit, f.file_cache_used AS used_chunks FROM neon_stat_file_cache f",
  );
  console.log(Object.values(rows[0]).join("  "));
  await new Promise((r) => setTimeout(r, 5000));
}
await c.end();
