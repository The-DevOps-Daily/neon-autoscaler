import { loadEnv, need } from "./lib/env.mjs";
import { neonApi, waitOps } from "./lib/neonapi.mjs";
import { loadState, saveState } from "./lib/state.mjs";

// One project, three computes on the same data:
//   main       autoscaling 0.25-4 CU (the compute under test)
//   fixed-025  fixed 0.25 CU (what you pay at the floor)
//   fixed-4    fixed 4 CU (the ceiling the autoscaler can reach)
// The fixed branches are created after the data load (02-load-data.mjs), so they share it.
const env = loadEnv();
const api = neonApi(need(env, "NEON_API_KEY"));
const region = env.NEON_REGION || "aws-eu-central-1";
if (loadState()) throw new Error(".state/project.json exists: run cleanup first");

const { project, connection_uris, endpoints } = await api("POST", "/projects", {
  project: {
    name: "autoscaler-measured",
    org_id: need(env, "NEON_ORG_ID"),
    region_id: region,
    pg_version: 17,
    // -1: never suspend, so the Local File Cache survives between runs unless we restart.
    default_endpoint_settings: { autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 4, suspend_timeout_seconds: -1 },
  },
});
await waitOps(api, project.id);
saveState({
  projectId: project.id,
  region,
  computes: { auto: { branchId: endpoints[0].branch_id, endpointId: endpoints[0].id, uri: connection_uris[0].connection_uri } },
});
console.log(`project ${project.id} in ${region}, autoscaling compute ${endpoints[0].id}`);
