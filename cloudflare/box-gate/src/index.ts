// Worker entry: every request to a box name passes the gate first.
import { configFromEnv, handle, notFound } from "./gate.ts";
import type { GateEnv } from "./gate.ts";

export default {
  async fetch(request: Request, env: GateEnv): Promise<Response> {
    let settings;
    try {
      settings = configFromEnv(env);
    } catch (err) {
      console.error("box-gate: not configured, refusing everything:", err instanceof Error ? err.message : "error");
      return notFound();
    }
    // fetch(request) from a Worker on a route goes on to the origin of that
    // name, which is the box's tunnel.
    return handle(request, settings.cfg, settings.closed, (req) => fetch(req), Math.floor(Date.now() / 1000));
  },
};
