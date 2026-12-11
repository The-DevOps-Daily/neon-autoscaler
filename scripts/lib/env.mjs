import { existsSync, readFileSync } from "node:fs";

// .secrets.env holds your API keys (see .env.example). .env is written by
// `neon link` / `neon deploy` and holds the linked branch's credentials.
export function loadEnv(...files) {
  const out = {};
  for (const f of files.length ? files : [".secrets.env", ".env"]) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
      if (m) out[m[1]] = m[2];
    }
  }
  return out;
}

export function need(env, k) {
  if (!env[k]) throw new Error(`missing ${k}`);
  return env[k];
}
