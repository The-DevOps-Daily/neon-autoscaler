import { loadEnv, need } from "./lib/env.mjs";
import { neonApi, waitOps } from "./lib/neonapi.mjs";
import { loadState, saveState } from "./lib/state.mjs";

// node scripts/06-fresh-branch.mjs create <name> <cu> | delete <name>
// A new branch of main gets a new compute with an empty cache. A restart is not enough
// for a cold start: Neon restores the cache contents when a compute restarts.
const [cmd, name, cu] = process.argv.slice(2);
const api = neonApi(need(loadEnv(), "NEON_API_KEY"));
const s = loadState();
if (cmd === "create") {
  const r = await api("POST", `/projects/${s.projectId}/branches`, {
    branch: { name, parent_id: s.computes.auto.branchId },
    endpoints: [{ type: "read_write", autoscaling_limit_min_cu: +cu, autoscaling_limit_max_cu: +cu, suspend_timeout_seconds: -1 }],
  });
  await waitOps(api, s.projectId);
  const { uri } = await api(
    "GET",
    `/projects/${s.projectId}/connection_uri?branch_id=${r.branch.id}&database_name=neondb&role_name=neondb_owner`,
  );
  s.computes[name] = { branchId: r.branch.id, endpointId: r.endpoints[0].id, uri, cu: +cu, fresh: true };
  saveState(s);
  console.log(`branch ${name}: new compute ${r.endpoints[0].id}, fixed ${cu} CU`);
} else if (cmd === "delete") {
  await api("DELETE", `/projects/${s.projectId}/branches/${s.computes[name].branchId}`);
  await waitOps(api, s.projectId);
  delete s.computes[name];
  saveState(s);
  console.log(`branch ${name} deleted`);
} else throw new Error("usage: create <name> <cu> | delete <name>");
