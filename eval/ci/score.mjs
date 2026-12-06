// Score eval/ci/out/answers.jsonl with the pre-registered metric (eval/ci/PREREGISTER.md).
// Usage: node eval/ci/score.mjs [answers file] [--keys-from cond]  -> prints JSON; --write merges it into numbers.json as "citeintegrity".
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const file = process.argv.find((a, i) => i > 1 && !a.startsWith("--")) || path.join(ROOT, "eval", "ci", "out", "answers.jsonl");
const POS = new Set(["CONTRADICT", "NOT_SUBSTANTIATE", "IRRELEVANT"]);
const NEG = new Set(["ACCURATE", "INDIRECT", "INDIRECT_NOT_REVIEW"]);
const flag = (label) => label === "not_found" || label === "contradicted";

const rows = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
// Latest code version per condition only.
const lastV = {}; for (const r of rows) lastV[r.cond] = r.v;
const by = {}; for (const r of rows) if (r.v === lastV[r.cond]) (by[r.cond] ||= new Map()).set(r.key, r);
const conds = Object.keys(by);
// Only contexts every condition answered, so all conditions are scored on the same set.
const keys = [...by[conds[0]].keys()].filter((k) => conds.every((c) => by[c].has(k)));

function stats(cond, ks) {
  let tp = 0, fp = 0, fn = 0, tn = 0, minorFlag = 0, minor = 0;
  for (const k of ks) { const r = by[cond].get(k); const f = flag(r.label);
    if (POS.has(r.gold)) f ? tp++ : fn++; else if (NEG.has(r.gold)) f ? fp++ : tn++; else { minor++; if (f) minorFlag++; } }
  const p = tp / Math.max(1, tp + fp), rc = tp / Math.max(1, tp + fn);
  return { tp, fp, fn, tn, precision: p, recall: rc, f1: p + rc ? 2 * p * rc / (p + rc) : 0, false_alarm: fp / Math.max(1, fp + tn), minor, minor_flagged: minorFlag };
}
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const B = 2000, boot = Object.fromEntries(conds.map((c) => [c, []]));
const diffs = {};
for (let b = 0; b < B; b++) {
  const ks = keys.map(() => keys[Math.floor(rnd() * keys.length)]);
  const f = Object.fromEntries(conds.map((c) => [c, stats(c, ks).f1]));
  for (const c of conds) boot[c].push(f[c]);
  for (const a of conds) for (const c of conds) if (a !== c) (diffs[a + "-" + c] ||= []).push(f[a] - f[c]);
}
const ci = (xs) => { const s = [...xs].sort((a, b) => a - b); return [s[Math.floor(0.025 * s.length)], s[Math.floor(0.975 * s.length)]].map((x) => +x.toFixed(3)); };
const r3 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(3) : v]));
const out = { n: keys.length, positives: keys.filter((k) => POS.has(by[conds[0]].get(k).gold)).length, negatives: keys.filter((k) => NEG.has(by[conds[0]].get(k).gold)).length,
  code: lastV, conditions: Object.fromEntries(conds.map((c) => [c, { ...r3(stats(c, keys)), f1_ci95: ci(boot[c]) }])),
  f1_differences: Object.fromEntries(Object.entries(diffs).map(([k, v]) => [k, { mean: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(3), ci95: ci(v) }])) };
console.log(JSON.stringify(out, null, 1));
if (process.argv.includes("--write")) {
  const nf = path.join(ROOT, "numbers.json"); const n = JSON.parse(fs.readFileSync(nf, "utf8")); n.citeintegrity = out; fs.writeFileSync(nf, JSON.stringify(n, null, 2) + "\n");
}
