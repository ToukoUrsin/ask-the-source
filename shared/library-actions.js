// The open-access library agent's site action: search any paper Europe PMC can open, by PMCID, PMID or DOI.
import { readPaper } from "./europepmc.js";
import { indexPaper, QUERY_SCHEMA } from "./paper-actions.js";
import { search } from "./search.js";
import { paperAsText } from "./prompts.js";

const papers = new Map();
async function load(id) {
  const key = String(id).trim().toLowerCase();
  if (!papers.has(key)) papers.set(key, readPaper(id).then((p) => p && { paper: p, index: indexPaper(p) }));
  try { return await papers.get(key); } catch (e) { papers.delete(key); throw e; }
}

/** read_paper (v3 library agent): one paper's whole open text from Europe PMC. */
export function libraryReadAction(availability, callerOrigins) {
  return {
    name: "read_paper",
    description: "Read one paper's open text in Europe PMC: the full text when it is open access, otherwise the abstract. Give the paper's PMCID, PMID or DOI. Returns the text by section and which text it is. Changes nothing.",
    effect: "read",
    availability,
    ...(callerOrigins ? { callerOrigins } : {}),
    inputSchema: { type: "object", properties: {
      paper: { type: "string", minLength: 4, maxLength: 200, description: "The paper's PMCID (PMC...), PMID or DOI, exactly as in the request." } }, required: ["paper"], additionalProperties: false },
    execute: async ({ paper }) => {
      const loaded = await load(paper);
      if (!loaded) return { ok: false, reason: "Europe PMC does not know " + paper + "." };
      const p = loaded.paper;
      if (p.textKind === "none") return { ok: false, reason: "No open text for this paper: Europe PMC has neither its full text nor its abstract." };
      return { ok: true, paper: p.title, text_kind: p.textKind, text: paperAsText(p).slice(0, 240000) };
    },
  };
}

export function libraryAction(availability, callerOrigins) {
  return {
    name: "find_passages",
    description: "Search one paper's open text in Europe PMC: the full text when it is open access, otherwise the abstract. Give the paper's PMCID, PMID or DOI. Returns up to 5 passages with their section, and which text was searched. Changes nothing.",
    effect: "read",
    availability,
    ...(callerOrigins ? { callerOrigins } : {}),
    inputSchema: { type: "object", properties: {
      paper: { type: "string", minLength: 4, maxLength: 200, description: "The paper's PMCID (PMC...), PMID or DOI, exactly as in the request." },
      query: QUERY_SCHEMA }, required: ["paper", "query"], additionalProperties: false },
    execute: async ({ paper, query }) => {
      const loaded = await load(paper);
      if (!loaded) return { ok: false, reason: "Europe PMC does not know " + paper + "." };
      const { paper: p, index } = loaded;
      if (p.textKind === "none") return { ok: false, reason: "No open text for this paper: Europe PMC has neither its full text nor its abstract." };
      return { ok: true, paper: p.title, text: p.textKind, passages: search(index, query, 5).map(({ section, text }) => ({ section, text })) };
    },
  };
}
