// Score eval/out/answers.jsonl into numbers.json. Usage: node eval/score.mjs
import fs from "node:fs";
import path from "node:path";
const here = path.dirname(new URL(import.meta.url).pathname);
const rows = fs.readFileSync(path.join(here, "out/answers.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const versions = [...new Set(rows.map((r) => r.v))];
if (versions.length !== 1 || !versions[0]) { console.error("answers come from different code versions:", versions); process.exit(1); }
const GOLD = { SUPPORT: "supported", CONTRADICT: "contradicted", NEI: "not_found" };
// SciFact claims are single findings, so "partly" is scored two ways:
//   green  = only "supports" counts as supported (what the site's green means);
//   any    = "partly" counts as supported too (the pessimistic reading of a light-green mark).
const RAW = { green: { supports: "supported", partly: "not_found", does_not_say: "not_found", contradicts: "contradicted", "": "not_found" },
  any: { supports: "supported", partly: "supported", does_not_say: "not_found", contradicts: "contradicted", "": "not_found" } };
const LAB = { green: { supported: "supported", partial: "not_found", not_found: "not_found", contradicted: "contradicted", unavailable: "not_found" },
  any: { supported: "supported", partial: "supported", not_found: "not_found", contradicted: "contradicted", unavailable: "not_found" } };
// Conditions: title = model sees claim + title only (judging a citation without opening it);
// full = model reads the whole abstract in one prompt (strongest naive baseline);
// full_gated = the same answer with our quote check; agent = paper agent with passage search + quote check (ours).
const conds = (m) => ({
  title: (r) => RAW[m][r.title.verdict] ?? "not_found",
  full: (r) => RAW[m][r.full.verdict] ?? "not_found",
  full_gated: (r) => LAB[m][r.full.label],
  agent: (r) => LAB[m][r.agent.label],
});
function wilson(k, n) { if (!n) return [0, 0]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [+((c - m) / d).toFixed(3), +((c + m) / d).toFixed(3)]; }
const out = { code_version: versions[0], dataset: "SciFact dev (Wadden et al. 2020, AllenAI, CC BY-NC 2.0): " + rows.length + " claim-paper pairs from real citation sentences, labelled by experts", model: "gpt-6-luna", conditions: {}, conditions_partly_as_support: {} };
for (const [mode, key] of [["green", "conditions"], ["any", "conditions_partly_as_support"]])
for (const [name, f] of Object.entries(conds(mode))) {
  let ok = 0, falseSup = 0, notSup = 0, sup = 0, supHit = 0, saidSup = 0, saidSupWrong = 0, wrongDir = 0;
  for (const r of rows) {
    const g = GOLD[r.gold], p = f(r);
    if (p === g) ok++;
    if (g !== "supported") { notSup++; if (p === "supported") falseSup++; }
    if (g === "supported") { sup++; if (p === "supported") supHit++; }
    if (p === "supported") { saidSup++; if (g !== "supported") saidSupWrong++; }
    if ((g === "supported" && p === "contradicted") || (g === "contradicted" && p === "supported")) wrongDir++;
  }
  out[key][name] = { n: rows.length, accuracy: +(ok / rows.length).toFixed(3), accuracy_ci95: wilson(ok, rows.length),
    false_support_rate: +(falseSup / notSup).toFixed(3), false_support: falseSup, not_supported_pairs: notSup, false_support_ci95: wilson(falseSup, notSup),
    support_recall: +(supHit / sup).toFixed(3), support_precision: +(saidSup ? 1 - saidSupWrong / saidSup : 0).toFixed(3),
    flipped: wrongDir };
}
out.agent_quote_rejections = rows.filter((r) => ["supports", "partly", "contradicts"].includes(r.agent.verdict) && r.agent.label === "not_found").length;
out.agent_mean_searches = +(rows.reduce((n, r) => n + (r.agent.searches?.length || 0), 0) / rows.length).toFixed(2);
fs.writeFileSync(path.join(here, "../numbers.json"), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
