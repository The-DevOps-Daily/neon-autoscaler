import { fetchT, sleep } from "./run.mjs";

// Minimal Neon API client. The key is read from .secrets.env, never argv.
// 429 (rate limit) and 423 (another operation holds the project) are retried with
// backoff; api.retries counts them so a timed call can report that it waited.
export function neonApi(key) {
  async function api(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      const r = await fetchT(`https://console.neon.tech/api/v2${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      if ((r.status === 429 || r.status === 423 || r.status === 503) && attempt < 8) {
        api.retries++;
        await sleep(500 * 2 ** Math.min(attempt, 4));
        continue;
      }
      if (!r.ok) throw new Error(`${method} ${path} ${r.status}: ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : null;
    }
  }
  api.retries = 0;
  return api;
}

export async function waitOps(api, projectId, timeoutMs = 120000) {
  const t = Date.now();
  for (;;) {
    const { operations } = await api("GET", `/projects/${projectId}/operations?limit=50`);
    if (operations.some((o) => o.status === "failed" || o.status === "error")) throw new Error(`operation failed in ${projectId}`);
    if (operations.every((o) => ["finished", "skipped", "cancelled"].includes(o.status))) return;
    if (Date.now() - t > timeoutMs) throw new Error(`operations still running in ${projectId}`);
    await sleep(500);
  }
}

export async function endpointState(api, projectId, endpointId) {
  const { endpoint } = await api("GET", `/projects/${projectId}/endpoints/${endpointId}`);
  return endpoint.current_state;
}

// Suspend a compute and wait until the API reports it idle.
export async function suspend(api, projectId, endpointId) {
  if ((await endpointState(api, projectId, endpointId)) !== "idle") {
    await api("POST", `/projects/${projectId}/endpoints/${endpointId}/suspend`);
  }
  const t = Date.now();
  while ((await endpointState(api, projectId, endpointId)) !== "idle") {
    if (Date.now() - t > 60000) throw new Error(`compute ${endpointId} did not suspend`);
    await sleep(1000);
  }
}

// Ask Neon to suspend a compute and return without waiting. A suspending compute no
// longer counts toward the project's limit of concurrently active computes.
export async function suspendNoWait(api, projectId, endpointId) {
  try {
    await api("POST", `/projects/${projectId}/endpoints/${endpointId}/suspend`);
  } catch (e) {
    if (!/not.*active|idle|suspend/i.test(e.message)) throw e;
  }
}
