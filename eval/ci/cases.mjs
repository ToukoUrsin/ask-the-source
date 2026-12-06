// Write site/data/cases.json: real CITEINTEGRITY test citations shown on the site's first screen, with the expert label
// and the shipped check's recorded answer from the single test run (eval/ci/out/answers.jsonl, condition agent3v3).
//   node eval/ci/cases.mjs
import fs from "node:fs";
import path from "node:path";
import { lookup } from "../../shared/europepmc.js";
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const PICK = [
  // [key, group]
  ["PMC7328313/PMC8306334_1", "pair"], ["PMC7328313/PMC9514860_1", "pair"],
  ["PMC6954302/PMC7520874_1", "caught"], ["PMC2848616/PMC4399516_2", "caught"], ["PMC2811155/PMC2995166_4", "caught"],
  ["PMC7328313/PMC8162251_2", "missed"], ["PMC2811155/PMC2995477_1", "false_alarm"],
];
const rows = new Map(fs.readFileSync(path.join(ROOT, "eval/ci/data/test.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((r) => [r.key, r]));
const ans = fs.readFileSync(path.join(ROOT, "eval/ci/out/answers.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((a) => a.cond === "agent3v3");
// PMC8136807/PMC8570417_1 (caught) is left out: the cited paper has no open full text in Europe PMC now, so a live re-run could read only its abstract.
const last = new Map(ans.map((a) => [a.key, a]));
const meta = new Map();
async function info(id) {
  if (!meta.has(id)) {
    let m = null;
    for (let i = 0; i < 4 && !m; i++) { try { m = await lookup(id); } catch { await new Promise((ok) => setTimeout(ok, 3000)); } }
    meta.set(id, m ? { title: m.title, year: m.year, journal: m.journal, authors: m.authors, pmid: m.pmid, doi: m.doi } : { title: "" });
  }
  return meta.get(id);
}
const papers = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "eval/ci/data/papers", id + ".json"), "utf8"));
const out = [];
for (const [key, group] of PICK) {
  const r = rows.get(key); const a = last.get(key);
  const citing = key.split("/")[1].replace(/_\d+$/, "");
  const ci = await info(citing); const cd = await info(r.cited);
  out.push({ key, group, gold: r.label,
    citing: { pmcid: citing, ...ci },
    cited: { pmcid: r.cited, ...cd, title: cd.title || papers(r.cited).title },
    claim: r.context.replace(/\[\s*<\|(?:multi_)?cit\|>\s*\]/g, "[this paper]").replace(/<\|(?:multi_)?cit\|>/g, "[this paper]").replace(/<\|other_cit\|>/g, "[other work]").replace(/\s+/g, " ").trim(),
    before: (r.before || "").replace(/<\|[a-z_]+\|>/g, "").replace(/\s+/g, " ").trim(), multi: !!r.multi,
    recorded: { label: a.label, verdict: a.verdict, quote: a.quote && a.quote.toUpperCase() !== "NONE" ? a.quote : "", why: a.why, votes: a.searches, code: a.v } });
  console.error(group, key, r.label, "->", a.label, a.searches.join(","));
}
const n = JSON.parse(fs.readFileSync(path.join(ROOT, "numbers.json"), "utf8")).citeintegrity;
fs.writeFileSync(path.join(ROOT, "site/data/cases.json"), JSON.stringify({ source: n.test_set, run: "single pre-registered test run, 2026-12-06 (eval/ci, condition agent3v3, model gpt-6-luna)", cases: out }, null, 1) + "\n");
