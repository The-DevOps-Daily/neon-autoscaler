import { loadEnv, need } from "./lib/env.mjs";
import { neonApi, waitOps, suspend } from "./lib/neonapi.mjs";
import { loadState } from "./lib/state.mjs";

// node scripts/04-ctl.mjs suspend|restart <compute>
// restart gives a cold Local File Cache; suspend stops a fixed compute between runs.
const [cmd, name] = process.argv.slice(2);
const api = neonApi(need(loadEnv(), "NEON_API_KEY"));
const s = loadState();
const ep = s.computes[name]?.endpointId;
if (!ep) throw new Error(`unknown compute ${name}`);
if (cmd === "suspend") await suspend(api, s.projectId, ep);
else if (cmd === "restart") {
  await api("POST", `/projects/${s.projectId}/endpoints/${ep}/restart`);
  await waitOps(api, s.projectId);
} else throw new Error("usage: suspend|restart <compute>");
console.log(`${cmd} ${name} done`);
