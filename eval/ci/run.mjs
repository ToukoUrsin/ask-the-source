// CITEINTEGRITY eval: the paper agent vs the same model reading the cited paper's whole text in one prompt.
// Usage: HK_RELAY_TOKEN=... node eval/ci/run.mjs [--conds full,agent] [--sample N --seed S] [--workers W]
// Writes eval/ci/out/answers.jsonl (resumable, one row per context and condition). Score with eval/ci/score.mjs.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { chat, paperAgent, usage } from "../agent.mjs";
import { parseAnswer, decide } from "../../shared/textmatch.js";
import { ANSWER_FORMAT } from "../../shared/prompts.js";
import { ciRequest } from "./request.mjs";

if (!process.env.HK_RELAY_TOKEN && fs.existsSync(".relay-token")) process.env.HK_RELAY_TOKEN = fs.readFileSync(".relay-token", "utf8").trim();
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const DATA = path.join(ROOT, "eval", "ci", "data");
const OUT = path.join(ROOT, "eval", "ci", "out"); fs.mkdirSync(OUT, { recursive: true });
const ANS = path.join(OUT, arg("out", "answers.jsonl"));
const CONDS = arg("conds", "full,agent").split(",");
const rows = fs.readFileSync(path.join(DATA, "test.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const papers = new Map();
const paper = (id) => { if (!papers.has(id)) papers.set(id, JSON.parse(fs.readFileSync(path.join(DATA, "papers", id + ".json"), "utf8"))); return papers.get(id); };
const textOf = (p) => p.sections.map((s) => s.sentences.join(" ")).join("\n");

// A seeded sample, stratified: half major errors, half backed.
let todo = rows;
const N = +arg("sample", 0);
if (N) {
  let s = +arg("seed", 1); const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const shuffle = (a) => a.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const pos = shuffle(rows.filter((r) => ["CONTRADICT", "NOT_SUBSTANTIATE", "IRRELEVANT"].includes(r.label)));
  const neg = shuffle(rows.filter((r) => ["ACCURATE", "INDIRECT", "INDIRECT_NOT_REVIEW"].includes(r.label)));
  todo = [...pos.slice(0, N / 2), ...neg.slice(0, N / 2)];
}
const MEASURED = ["shared/prompts.js", "shared/search.js", "shared/textmatch.js", "eval/agent.mjs", "eval/ci/run.mjs", "eval/ci/request.mjs"];
const V = crypto.createHash("sha256").update(MEASURED.map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n")).digest("hex").slice(0, 12);
const done = new Set(fs.existsSync(ANS) ? fs.readFileSync(ANS, "utf8").trim().split("\n").filter(Boolean).map((l) => { const j = JSON.parse(l); return j.key + "|" + j.cond + "|" + j.v; }) : []);

const fullPrompt = (p, req) => chat([{ role: "user", content: `Paper title: ${p.title}\nPaper text:\n${textOf(p)}\n\n${req}\nJudge using only the paper text above.\n${ANSWER_FORMAT}` }], undefined, 400);

const jobs = [];
for (const r of todo) for (const c of CONDS) if (!done.has(r.key + "|" + c + "|" + V)) jobs.push([r, c]);
console.log("contexts", todo.length, "jobs", jobs.length, "code", V);
let i = 0;
async function worker() {
  while (i < jobs.length) {
    const [r, cond] = jobs[i++]; const p = paper(r.cited); const req = ciRequest(r); const t0 = Date.now();
    try {
      let text = "", searches;
      if (cond === "full") text = (await fullPrompt(p, req)).content || "";
      else if (cond === "agent") { const a = await paperAgent(p, null, { request: req }); text = a.text; searches = a.searches; }
      const ans = parseAnswer(text); const d = decide(ans, textOf(p));
      fs.appendFileSync(ANS, JSON.stringify({ key: r.key, cond, v: V, gold: r.label, verdict: ans.verdict, label: d.label, quote: ans.quote, why: ans.why, searches, ms: Date.now() - t0 }) + "\n");
    } catch (e) { console.error(r.key, cond, e.message); if (/relay 40/.test(e.message)) process.exit(2); }
    if (i % 20 === 0) console.log(new Date().toISOString(), i, "/", jobs.length, JSON.stringify(usage));
  }
}
await Promise.all(Array.from({ length: +arg("workers", 4) }, worker));
console.log("done", JSON.stringify(usage));
