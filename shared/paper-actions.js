// The paper agent's one site action: search the paper's own text. Shared by the paper page and its bridge.
import { buildIndex, search, windows } from "./search.js";
import { paperAsText } from "./prompts.js";

const indexes = new Map();
export function indexPaper(paper) {
  const passages = [];
  for (const s of paper.sections || []) passages.push(...windows(s.sentences, s.name));
  return buildIndex(passages);
}

async function loadFolder(folderUrl) {
  if (!indexes.has(folderUrl)) {
    indexes.set(folderUrl, fetch(new URL("text.json", folderUrl)).then(async (r) => {
      if (!r.ok) throw new Error("The paper's text could not be read (" + r.status + ").");
      const paper = await r.json();
      return { paper, index: indexPaper(paper) };
    }));
  }
  try { return await indexes.get(folderUrl); } catch (e) { indexes.delete(folderUrl); throw e; }
}

export const QUERY_SCHEMA = { type: "string", minLength: 2, maxLength: 300, description: "Words to look for, such as the key terms of the claim." };

/** read_paper (v3 agents): the paper's whole open text, by section. folderUrl is where text.json sits. */
export function readPaperAction(folderUrl, availability, callerOrigins) {
  return {
    name: "read_paper",
    description: "Read this paper's own open text (title, abstract and body, by section). Changes nothing.",
    effect: "read",
    availability,
    ...(callerOrigins ? { callerOrigins } : {}),
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const { paper } = await loadFolder(folderUrl);
      return { paper: paper.title, text: paperAsText(paper) };
    },
  };
}

/** find_passages for one paper whose text.json sits in folderUrl. */
export function findPassagesAction(folderUrl, availability, callerOrigins) {
  return {
    name: "find_passages",
    description: "Search this paper's own text (abstract and body). Returns up to 5 passages, each with its section. Changes nothing.",
    effect: "read",
    availability,
    ...(callerOrigins ? { callerOrigins } : {}),
    inputSchema: { type: "object", properties: { query: QUERY_SCHEMA }, required: ["query"], additionalProperties: false },
    execute: async ({ query }) => {
      const { paper, index } = await loadFolder(folderUrl);
      return { paper: paper.title, text: paper.textKind || "full", passages: search(index, query, 5).map(({ section, text }) => ({ section, text })) };
    },
  };
}
