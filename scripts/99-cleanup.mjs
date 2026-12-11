import { rmSync } from "node:fs";
import { loadEnv, need } from "./lib/env.mjs";
import { neonApi } from "./lib/neonapi.mjs";
import { loadState } from "./lib/state.mjs";

// Delete the test project (all three computes and branches go with it).
const api = neonApi(need(loadEnv(), "NEON_API_KEY"));
const s = loadState();
if (!s) throw new Error("no .state/project.json: nothing to delete");
await api("DELETE", `/projects/${s.projectId}`);
rmSync(".state", { recursive: true, force: true });
console.log(`deleted ${s.projectId}`);
