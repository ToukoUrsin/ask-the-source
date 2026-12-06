// The site actions the checker agent calls as website_* tools. Each wraps a function the page itself uses.
import { checkCitation, listCitations, linkPaper } from "./app.js";

export function registerActions(actions) {
  actions.register({
    name: "check_citation",
    description: "Check one reference of one citing sentence: the page asks that cited paper's own agent on its own site 3 times (after the visitor agrees on a consent card), checks every quote word for word against the paper's text, takes the majority and sets the label. Returns the label, the reason, how many answers agree and the quote.",
    effect: "write",
    availability: "local-only",
    inputSchema: { type: "object", additionalProperties: false, required: ["citation"], properties: {
      citation: { type: "integer", minimum: 1, maximum: 2000, description: "The citation number on the page." },
      reference: { type: "string", maxLength: 80, description: "The reference label, such as 12, as the visitor or the page gives it. Leave out when the sentence cites one paper." } } },
    execute: checkCitation,
  });
  actions.register({
    name: "link_paper",
    description: "Bind the cited_paper slot to the agent of one reference of one citing sentence (the paper's own agent, or the library agent), so you can ask it a question yourself. Returns which paper and agent it is. Changes nothing on the page.",
    effect: "read",
    availability: "local-only",
    inputSchema: { type: "object", additionalProperties: false, required: ["citation"], properties: {
      citation: { type: "integer", minimum: 1, maximum: 2000, description: "The citation number on the page." },
      reference: { type: "string", maxLength: 80, description: "The reference label, such as 12. Leave out when the sentence cites one paper." } } },
    execute: linkPaper,
  });
  actions.register({
    name: "list_citations",
    description: "List the paper's citing sentences with their references and their status so far, plus counts. Changes nothing.",
    effect: "read",
    availability: "local-only",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    execute: listCitations,
  });
}
