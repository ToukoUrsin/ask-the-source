// The citing paper as the checker site shows it: its text, its citing sentences and, for each cited
// reference, which agent can answer for it. Runs in the browser (live papers) and in Node (prepared papers).
import { meta, references, body } from "./jats.js";

/** Find the agent for one reference: its own paper agent from an index, else the library agent. */
export function agentFor(ref, index) {
  const ids = { pmcid: (ref.pmcid || "").toUpperCase(), pmid: ref.pmid || "", doi: (ref.doi || "").toLowerCase() };
  for (const [id, p] of Object.entries(index?.papers || {})) {
    if ((ids.pmcid && p.pmcid === ids.pmcid) || (ids.pmid && p.pmid === ids.pmid) || (ids.doi && p.doi === ids.doi)) {
      return { kind: "paper", url: p.agent, url3: p.agent3 || "", id, text: p.text || new URL("text.json", p.agent).href, sha256: p.sha256 || "" };
    }
  }
  const id = ids.pmcid || ids.pmid || (ids.doi ? ids.doi : "");
  if (id && index?.library) return { kind: "library", url: index.library, url3: index.library3 || "", id };
  return null;
}

/** Build the model of a citing paper from its JATS XML and an agent index. */
export function citingPaper(xml, index) {
  const m = meta(xml);
  const refs = references(xml);
  const b = body(xml);
  const used = new Set(b.citations.flatMap((c) => c.refs));
  const outRefs = {};
  for (const id of used) {
    const r = refs[id];
    if (!r) continue;
    outRefs[id] = { label: r.label.replace(/\.$/, ""), order: r.order, title: r.title || (r.text || "").slice(0, 160), year: r.year, firstAuthor: r.firstAuthor, source: r.source,
      pmcid: r.pmcid || "", pmid: r.pmid || "", doi: r.doi || "", agent: agentFor(r, index) };
  }
  // Paragraphs as sentences, each citing sentence pointing at its citation number.
  let k = 0;
  const sections = b.sections.map((s) => ({ name: s.name, paragraphs: s.paragraphs.map((p) => p.map((text) => {
    const c = b.citations[k];
    if (c && c.sentence === text && c.section === s.name) { k++; return { text: c.shown, n: c.n }; }
    return { text };
  })) }));
  return { meta: m, sections, citations: b.citations.map(({ n, section, sentence, refs }) => ({ n, section, sentence, refs: refs.filter((r) => outRefs[r]) })), refs: outRefs };
}
