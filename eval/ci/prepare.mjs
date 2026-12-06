// Build the CITEINTEGRITY test set in the shape our pipeline uses.
// Source: Sarol et al., "Assessing citation integrity in biomedical publications: corpus annotation and NLP models",
// Bioinformatics 2024 (PMC11231046), data from github.com/ScienceNLP-Lab/Citation-Integrity (MIT licence), Data/annotations.zip.
// Usage: node eval/ci/prepare.mjs <annotations/Test dir> [split name, default test]   -> eval/ci/data/<split>.jsonl, eval/ci/data/papers/<PMCID>.json
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2];
const SPLIT = process.argv[3] || "test";
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), "data");
fs.mkdirSync(path.join(OUT, "papers"), { recursive: true });

// Cited papers: references_sentence/<n>_<PMCID>.json is JSON lines of {par_id, sentences}; "#" lines are headings.
for (const f of fs.readdirSync(path.join(DIR, "references_sentence"))) {
  const pmcid = f.replace(/^\d+_/, "").replace(/\.json$/, "");
  const pars = fs.readFileSync(path.join(DIR, "references_sentence", f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let title = "", sec = { name: "Text", sentences: [] }; const sections = [sec];
  for (const p of pars) {
    const s = p.sentences || [];
    if (s.length === 1 && /^#+\s/.test(s[0])) {
      const h = s[0].replace(/^#+\s*/, "").trim();
      if (!title && /^#\s/.test(s[0])) { title = h; continue; }
      sec = { name: h, sentences: [] }; sections.push(sec); continue;
    }
    sec.sentences.push(...s.map((x) => x.trim()).filter(Boolean));
  }
  fs.writeFileSync(path.join(OUT, "papers", pmcid + ".json"), JSON.stringify({ pmcid, title, sections: sections.filter((x) => x.sentences.length) }));
}

// Citation contexts: citations/<n>_<PMCID>/<citingPMCID>_<k>.json with citation_context, citing_paragraph and the expert label.
const rows = [];
for (const d of fs.readdirSync(path.join(DIR, "citations")).sort()) {
  const cited = d.replace(/^\d+_/, "");
  for (const f of fs.readdirSync(path.join(DIR, "citations", d)).sort()) {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, "citations", d, f), "utf8"));
    const ctx = (j.citation_context || []).map((c) => c.text).join(" ").trim();
    const para = j.citing_paragraph || "";
    const start = (j.citation_context || [])[0]?.start ?? -1;
    const before = start > 0 ? para.slice(0, start).trim().split(/(?<=[.!?])\s+/).pop() || "" : "";
    rows.push({ key: cited + "/" + f.replace(/\.json$/, ""), cited, citing: f.replace(/_\d+\.json$/, ""), context: ctx, before, multi: /<\|multi_cit\|>/.test(ctx), marker: j.marker_span?.text || "", label: j.label });
  }
}
fs.writeFileSync(path.join(OUT, SPLIT + ".jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const by = {}; for (const r of rows) by[r.label] = (by[r.label] || 0) + 1;
console.log(rows.length, "contexts", JSON.stringify(by));
