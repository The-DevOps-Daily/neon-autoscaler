import { loadEnv, need } from "./lib/env.mjs";
import { neonApi, waitOps, suspend, endpointState } from "./lib/neonapi.mjs";
import { loadState } from "./lib/state.mjs";

// node scripts/04-ctl.mjs suspend|restart <compute>
// node scripts/04-ctl.mjs range <compute> <min CU> <max CU>
// restart gives a cold Local File Cache; suspend stops a fixed compute between runs;
// range changes a compute's autoscaling limits (min = max makes it fixed-size).
const [cmd, name, min, max] = process.argv.slice(2);
const api = neonApi(need(loadEnv(), "NEON_API_KEY"));
const s = loadState();
const ep = s.computes[name]?.endpointId;
if (!ep) throw new Error(`unknown compute ${name}`);
if (cmd === "suspend") await suspend(api, s.projectId, ep);
else if (cmd === "restart") {
  // A suspended compute is started instead: it comes up with an empty cache either way.
  const idle = (await endpointState(api, s.projectId, ep)) === "idle";
  await api("POST", `/projects/${s.projectId}/endpoints/${ep}/${idle ? "start" : "restart"}`);
  await waitOps(api, s.projectId);
} else if (cmd === "range") {
  await api("PATCH", `/projects/${s.projectId}/endpoints/${ep}`, {
    endpoint: { autoscaling_limit_min_cu: +min, autoscaling_limit_max_cu: +max },
  });
  await waitOps(api, s.projectId);
} else throw new Error("usage: suspend|restart <compute> | range <compute> <min> <max>");
console.log(`${cmd} ${name} done`);
