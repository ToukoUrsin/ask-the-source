// SciFact dev eval: does the paper-agent check beat the same model reading the source in one prompt?
// Usage: HK_RELAY_TOKEN=... node eval/run.mjs <scifact_dir> [limit]
// Writes eval/out/answers.jsonl (resumable) and numbers.json is built by eval/score.mjs.
import fs from "node:fs";
import path from "node:path";
import { buildIndex, search, windows } from "../shared/search.js";
import { parseAnswer, decide } from "../shared/textmatch.js";
import { ANSWER_FORMAT, paperAgentRules, claimRequest } from "../shared/prompts.js";

const DIR = process.argv[2];
const LIMIT = +(process.argv[3] || 1e9);
const URL_ = process.env.RELAY_URL || "https://hk-llm-relay.fly.dev/v1/chat/completions";
const TOKEN = process.env.HK_RELAY_TOKEN;
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), "out");
fs.mkdirSync(OUT, { recursive: true });
const ANS = path.join(OUT, "answers.jsonl");

const read = (f) => fs.readFileSync(path.join(DIR, f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const corpus = new Map(read("corpus.jsonl").map((d) => [d.doc_id, d]));
const pairs = [];
for (const c of read("claims_dev.jsonl")) for (const d of c.cited_doc_ids) {
  const ev = c.evidence[String(d)];
  pairs.push({ key: c.id + ":" + d, claim: c.claim, doc: d, gold: ev ? ev[0].label : "NEI" });
}
const done = new Set(fs.existsSync(ANS) ? fs.readFileSync(ANS, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).key) : []);

// 30 requests/min per token on the relay: space calls 2.2 s apart.
let next = 0;
async function slot() { const now = Date.now(); const at = Math.max(now, next); next = at + 2200; if (at > now) await new Promise((r) => setTimeout(r, at - now)); }
let usage = { prompt: 0, completion: 0, calls: 0 };
async function chat(messages, tools) {
  for (let attempt = 0; attempt < 6; attempt++) {
    await slot();
    const r = await fetch(URL_, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({ model: "gpt-6-luna", messages, tools, max_tokens: 400, temperature: 0 }) }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
    if (r.ok) { const j = await r.json(); usage.prompt += j.usage?.prompt_tokens || 0; usage.completion += j.usage?.completion_tokens || 0; usage.calls++; return j.choices[0].message; }
    const body = await r.text();
    if (r.status === 402 || r.status === 401 || r.status === 403) throw new Error("relay " + r.status + " " + body);
    await new Promise((res) => setTimeout(res, (r.status === 429 ? 20000 : 5000) * (attempt + 1)));
  }
  throw new Error("relay failed 6 times");
}

const FIND = { type: "function", function: { name: "website_find_passages", description: "Search this paper's own text. Returns up to 4 passages with their section.",
  parameters: { type: "object", properties: { query: { type: "string", description: "Words to look for." } }, required: ["query"] } } };

async function paperAgent(doc, claim) {
  const index = buildIndex(windows(doc.abstract, "Abstract"));
  const messages = [{ role: "system", content: paperAgentRules(doc.title) }, { role: "user", content: claimRequest(claim) }];
  const searches = [];
  for (let step = 0; step < 5; step++) {
    const m = await chat(messages, step < 4 ? [FIND] : undefined);
    messages.push(m);
    if (!m.tool_calls?.length) return { text: m.content || "", searches };
    for (const tc of m.tool_calls) {
      let q = ""; try { q = JSON.parse(tc.function.arguments).query || ""; } catch {}
      const hits = search(index, q, 4);
      searches.push(q);
      messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify({ passages: hits.map(({ section, text }) => ({ section, text })) }) });
    }
  }
  return { text: "", searches };
}

const titleOnly = (doc, claim) => chat([{ role: "user", content: `A paper titled "${doc.title}" is cited for this claim: "${claim}". Judge whether the paper supports it.\n${ANSWER_FORMAT}` }]);
const fullText = (doc, claim) => chat([{ role: "user", content: `Paper title: ${doc.title}\nPaper text:\n${doc.abstract.join(" ")}\n\nThis paper is cited for this claim: "${claim}". Judge whether the paper supports it, using only the text above.\n${ANSWER_FORMAT}` }]);

const todo = pairs.filter((p) => !done.has(p.key)).slice(0, LIMIT);
console.log("pairs", pairs.length, "done", done.size, "todo", todo.length);
let i = 0;
async function worker() {
  while (i < todo.length) {
    const p = todo[i++]; const doc = corpus.get(p.doc); const src = doc.abstract.join(" ");
    try {
      const [t, f, a] = await Promise.all([titleOnly(doc, p.claim), fullText(doc, p.claim), paperAgent(doc, p.claim)]);
      const row = { key: p.key, gold: p.gold };
      for (const [name, text] of [["title", t.content], ["full", f.content], ["agent", a.text]]) {
        const ans = parseAnswer(text);
        row[name] = { verdict: ans.verdict, quote: ans.quote, label: decide(ans, src).label, raw: text };
      }
      row.agent.searches = a.searches;
      fs.appendFileSync(ANS, JSON.stringify(row) + "\n");
    } catch (e) { console.error(p.key, e.message); if (/relay 40/.test(e.message)) process.exit(2); }
    if (i % 10 === 0) console.log(new Date().toISOString(), i, "/", todo.length, JSON.stringify(usage));
  }
}
await Promise.all([worker(), worker(), worker()]);
console.log("done", JSON.stringify(usage));
