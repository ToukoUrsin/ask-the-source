// Local only, for recording runs: an OpenAI-compatible endpoint on 127.0.0.1 that adds CORS and forwards to
// an upstream router with a key from the environment, so the key never reaches the page.
//   UPSTREAM=https://hk-llm-relay.fly.dev/v1 UPSTREAM_KEY=... node scripts/relay-proxy.mjs [port]
import http from "node:http";
const PORT = +(process.argv[2] || 8787);
const UP = process.env.UPSTREAM; const KEYS = String(process.env.UPSTREAM_KEY || "").split(",").filter(Boolean); let turn = 0; // several keys, comma-separated: used in turn
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, GET, OPTIONS" };
http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) { res.writeHead(404, cors); return res.end("not found"); }
  const chunks = []; for await (const c of req) chunks.push(c);
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(UP + "/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + KEYS[turn++ % KEYS.length] }, body: Buffer.concat(chunks) });
    if (r.status === 429 && attempt < 4) { await new Promise((ok) => setTimeout(ok, 15000 * (attempt + 1))); continue; }
    res.writeHead(r.status, { ...cors, "content-type": r.headers.get("content-type") || "application/json" });
    if (r.body) for await (const c of r.body) res.write(c);
    return res.end();
  }
}).listen(PORT, "127.0.0.1", () => console.log("proxy on http://127.0.0.1:" + PORT + "/v1"));
