// SciFact dev eval: does the paper-agent check beat the same model reading the source in one prompt?
// Usage: HK_RELAY_TOKEN=... node eval/run.mjs <scifact_dir> [limit]
// Writes eval/out/answers.jsonl (resumable) and numbers.json is built by eval/score.mjs.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { chat, paperAgent, usage } from "./agent.mjs";
import { parseAnswer, decide } from "../shared/textmatch.js";
import { ANSWER_FORMAT } from "../shared/prompts.js";

const DIR = process.argv[2];
const LIMIT = +(process.argv[3] || 1e9);
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const OUT = path.join(ROOT, "eval", "out");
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

// The paper agent is the same loop, rules and search as the scan and the browser kit (eval/agent.mjs).
const paperAgentOn = (doc, claim) => paperAgent({ title: doc.title, sections: [{ name: "Abstract", sentences: doc.abstract }] }, claim);
// Every row carries a hash of the files that decide a verdict, so numbers.json can show which code it measured.
const MEASURED = ["shared/prompts.js", "shared/search.js", "shared/textmatch.js", "eval/agent.mjs", "eval/run.mjs"];
const V = crypto.createHash("sha256").update(MEASURED.map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n")).digest("hex").slice(0, 12);

const titleOnly = (doc, claim) => chat([{ role: "user", content: `A paper titled "${doc.title}" is cited for this claim: "${claim}". Judge whether the paper supports it.\n${ANSWER_FORMAT}` }]);
const fullText = (doc, claim) => chat([{ role: "user", content: `Paper title: ${doc.title}\nPaper text:\n${doc.abstract.join(" ")}\n\nThis paper is cited for this claim: "${claim}". Judge whether the paper supports it, using only the text above.\n${ANSWER_FORMAT}` }]);

const todo = pairs.filter((p) => !done.has(p.key)).slice(0, LIMIT);
console.log("pairs", pairs.length, "done", done.size, "todo", todo.length);
let i = 0;
async function worker() {
  while (i < todo.length) {
    const p = todo[i++]; const doc = corpus.get(p.doc); const src = doc.abstract.join(" ");
    try {
      const [t, f, a] = await Promise.all([titleOnly(doc, p.claim), fullText(doc, p.claim), paperAgentOn(doc, p.claim)]);
      const row = { key: p.key, gold: p.gold, v: V };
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
