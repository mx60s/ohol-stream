// HTTP API for the viewer. Contract: src/api-types.ts.

import http from "node:http";
import type { Population } from "./population.ts";
import type { EventLog } from "./events.ts";
import type { GameData } from "./game/gameData.ts";

export function startApi(port: number, pop: Population, log: EventLog, gd: GameData, cfgToken = "") {
  const sseClients = new Set<http.ServerResponse>();
  log.on("event", (e) => {
    const line = `data: ${JSON.stringify(e)}\n\n`;
    for (const c of sseClients) c.write(line);
  });
  setInterval(() => {
    for (const c of sseClients) c.write(": ping\n\n");
  }, 20000);

  let namesCache: string | null = null;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    if (req.method === "OPTIONS") return void res.end();
    const json = (body: unknown) => {
      res.setHeader("content-type", "application/json");
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    try {
      switch (url.pathname) {
        case "/":
        case "/health":
          return json({ ok: true });
        case "/api/state":
          return json(pop.state());
        case "/api/map":
          return json(pop.map());
        case "/api/events":
          return json({ events: log.since(Number(url.searchParams.get("since") ?? 0)) });
        case "/api/objects":
          namesCache ??= JSON.stringify({ names: gd.allNames() });
          return json(namesCache);
        case "/api/start":
          if (req.method !== "POST" || !cfgToken || url.searchParams.get("token") !== cfgToken) {
            res.statusCode = 403;
            return json({ error: "forbidden" });
          }
          if (pop.halted) return json({ ok: false, error: "run already halted; restart the process for a new run" });
          void pop.start();
          return json({ ok: true });
        case "/api/halt":
          if (req.method !== "POST" || !cfgToken || url.searchParams.get("token") !== cfgToken) {
            res.statusCode = 403;
            return json({ error: "forbidden" });
          }
          pop.halt("stopped by operator");
          return json({ ok: true });
        case "/api/stream":
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
          res.write(": hello\n\n");
          sseClients.add(res);
          req.on("close", () => sseClients.delete(res));
          return;
        default:
          res.statusCode = 404;
          return json({ error: "not found" });
      }
    } catch (e) {
      res.statusCode = 500;
      json({ error: String(e) });
    }
  });
  server.listen(port, () => console.log(`api listening on :${port}`));
  return server;
}
