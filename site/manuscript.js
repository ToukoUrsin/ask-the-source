// A pasted manuscript (a draft, not yet published) becomes the same model as a paper from Europe PMC:
// plain text with numbered citations ([3], [1,2], [4-6]) and a numbered reference list is written as minimal JATS,
// then read by the same code (lib/citing.js). The text never leaves this browser; only each citing sentence is sent,
// after the consent card, to the agent of the paper it cites.

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const REFS_HEAD = /^\s*(references|reference list|bibliography|literature cited|works cited)\s*:?\s*$/im;

/** Split a reference list into {label, text}. Entries start with "1.", "[1]" or "1)". */
export function splitRefs(block) {
  const out = []; let cur = null;
  for (const line of block.split(/\r?\n/)) {
    const m = line.match(/^\s*\[?(\d{1,3})[\].)]?\s+(\S.*)$/);
    if (m) { cur = { label: m[1], text: m[2].trim() }; out.push(cur); }
    else if (cur && line.trim()) cur.text += " " + line.trim();
  }
  return out;
}

/** The article title inside a reference: after "(2020)." (APA) or the second ". " segment (Vancouver). */
export function titleGuess(text) {
  const t = text.replace(/\s+/g, " ").trim();
  const apa = t.match(/\(\d{4}[a-z]?\)\.\s*([^.?!]{12,}[.?!])/);
  if (apa) return apa[1].replace(/[.]$/, "").trim();
  const parts = t.split(/(?<=[a-z0-9)\]])\.\s+(?=[A-Z0-9“"])/);
  const pick = parts.length > 1 ? parts[1] : parts[0];
  return pick.replace(/[.]$/, "").trim();
}

/** Expand "1, 3-5" into ["1","3","4","5"] (ranges up to 30). */
function nums(inner) {
  const out = [];
  for (const part of inner.split(/\s*[,;]\s*/)) {
    const r = part.match(/^(\d+)\s*[-–—]\s*(\d+)$/);
    if (r && +r[2] > +r[1] && +r[2] - +r[1] <= 30) for (let i = +r[1]; i <= +r[2]; i++) out.push(String(i));
    else if (/^\d+$/.test(part)) out.push(part);
    else return null;
  }
  return out;
}

/** Plain text -> {xml, title, nRefs, nCites}. Throws with a plain reason when it cannot read it. */
export function manuscriptXml(text) {
  text = String(text || "").replace(/\r/g, "");
  const m = text.match(REFS_HEAD);
  if (!m) throw new Error("No reference list found. Put the references at the end, under a line that says References.");
  const bodyText = text.slice(0, m.index), refs = splitRefs(text.slice(m.index + m[0].length));
  if (!refs.length) throw new Error("The reference list has no numbered entries (1. …, [1] … or 1) …).");
  const labels = new Set(refs.map((r) => r.label));
  const isHead = (l) => l.length < 80 && !/[.!?:]$/.test(l) && !/\[\d/.test(l);
  const blocks = [];
  for (const raw of bodyText.split(/\n\s*\n/)) {
    const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
    // A heading on its own line at the top of a block ("Introduction" then the paragraph).
    while (lines.length > 1 && isHead(lines[0])) blocks.push(lines.shift());
    if (lines.length) blocks.push(lines.join(" "));
  }
  let title = "";
  if (blocks.length && blocks[0].length < 220 && !/\[\d/.test(blocks[0]) && !/[.!?]$/.test(blocks[0])) title = blocks.shift().replace(/^title:\s*/i, "");
  let nCites = 0;
  const cite = (s) => s.replace(/\[(\d[\d\s,;–—-]*)\]/g, (all, inner) => {
    const ns = nums(inner.trim());
    if (!ns || !ns.every((n) => labels.has(n))) return esc(all);
    nCites++;
    return "[" + ns.map((n) => '<xref ref-type="bibr" rid="r' + n + '">' + n + "</xref>").join(",") + "]";
  });
  let body = "<sec>";
  for (const b of blocks) {
    // A short line without a full stop is a heading.
    if (isHead(b)) { body += "</sec><sec><title>" + esc(b) + "</title>"; continue; }
    const parts = b.split(/(\[\d[\d\s,;–—-]*\])/);
    body += "<p>" + parts.map((p, i) => (i % 2 ? cite(p) : esc(p))).join("") + "</p>";
  }
  body += "</sec>";
  const refXml = refs.map((r) => '<ref id="r' + r.label + '"><label>' + r.label + "</label><mixed-citation>" + esc(r.text) +
    (r.text.match(/^([A-Z][A-Za-z'’-]+)[ ,]/) ? " <surname>" + esc(r.text.match(/^([A-Z][A-Za-z'’-]+)[ ,]/)[1]) + "</surname>" : "") +
    (r.text.match(/\b(19|20)\d{2}\b/) ? " <year>" + r.text.match(/\b(19|20)\d{2}\b/)[0] + "</year>" : "") +
    " <article-title>" + esc(titleGuess(r.text)) + "</article-title></mixed-citation></ref>").join("");
  const xml = "<article><front><article-meta><title-group><article-title>" + esc(title || "Your manuscript") + "</article-title></title-group></article-meta></front><body>" +
    body + "</body><back><ref-list>" + refXml + "</ref-list></back></article>";
  if (!nCites) throw new Error("No numbered citations like [1] or [2,3] were found in the text.");
  return { xml, title: title || "Your manuscript", nRefs: refs.length, nCites };
}

export const EXAMPLE = `ACE2 in airway disease: a short example draft

Introduction
Angiotensin-converting enzyme 2 (ACE2) is known to be a cell receptor for SARS-CoV [1]. ACE2 levels in the sputum of asthma patients are greater than those of the healthy population [2]. Creatine supplementation may improve memory in healthy people, especially in older adults [3].

References
1. Li W, Moore MJ, Vasilieva N, et al. Angiotensin-converting enzyme 2 is a functional receptor for the SARS coronavirus. Nature. 2003;426(6965):450-454.
2. Peters MC, Sajuthi S, Deford P, et al. COVID-19-related genes in sputum cells in asthma. Relationship to demographic features and corticosteroids. Am J Respir Crit Care Med. 2020;202(1):83-90.
3. Prokopidis K, Giannos P, Triantafyllidis KK, et al. Effects of creatine supplementation on memory in healthy individuals: a systematic review and meta-analysis of randomized controlled trials. Nutr Rev. 2023;81(4):416-427.
`;
