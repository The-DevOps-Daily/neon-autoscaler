import pg from "pg";
import { readFileSync } from "node:fs";
import { loadEnv, need } from "./lib/env.mjs";
import { neonApi, waitOps } from "./lib/neonapi.mjs";
import { loadState, saveState } from "./lib/state.mjs";

// Fill the accounts table on the autoscaling compute (rows are generated server side),
// then branch it twice for the two fixed-size computes, so all three read the same data.
const ROWS = 16_000_000;
const CHUNK = 1_000_000;
const env = loadEnv();
const api = neonApi(need(env, "NEON_API_KEY"));
const s = loadState();

const c = new pg.Client({ connectionString: s.computes.auto.uri });
await c.connect();
await c.query(readFileSync("sql/schema.sql", "utf8"));
for (let lo = 1; lo <= ROWS; lo += CHUNK) {
  const t = performance.now();
  await c.query(
    `INSERT INTO accounts SELECT g, (g - 1) / 100000 + 1, 0, '' FROM generate_series($1::int, $2::int) g`,
    [lo, lo + CHUNK - 1],
  );
  console.log(`rows ${lo}-${lo + CHUNK - 1} in ${((performance.now() - t) / 1000).toFixed(1)} s`);
}
await c.query("VACUUM ANALYZE accounts");
const { rows } = await c.query(
  "SELECT pg_size_pretty(pg_table_size('accounts')) AS heap, pg_size_pretty(pg_indexes_size('accounts')) AS idx",
);
console.log("size", rows[0]);
await c.end();

for (const [name, cu] of [["fixed-025", 0.25], ["fixed-4", 4]]) {
  const r = await api("POST", `/projects/${s.projectId}/branches`, {
    branch: { name, parent_id: s.computes.auto.branchId },
    endpoints: [{ type: "read_write", autoscaling_limit_min_cu: cu, autoscaling_limit_max_cu: cu, suspend_timeout_seconds: -1 }],
  });
  await waitOps(api, s.projectId);
  const { uri } = await api(
    "GET",
    `/projects/${s.projectId}/connection_uri?branch_id=${r.branch.id}&database_name=neondb&role_name=neondb_owner`,
  );
  s.computes[name] = { branchId: r.branch.id, endpointId: r.endpoints[0].id, uri, cu };
  console.log(`branch ${name}: compute ${r.endpoints[0].id} fixed ${cu} CU`);
}
saveState(s);
