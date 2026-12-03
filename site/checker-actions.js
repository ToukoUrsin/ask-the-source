// The site actions the checker agent calls as website_* tools. Each wraps a function the page itself uses.
import { getCitation, recordVerdict, listCitations } from "./app.js";

export function registerActions(actions) {
  actions.register({
    name: "get_citation",
    description: "Read one citing sentence and one reference it cites, and link cited_paper to that paper's agent. Returns the exact request to send to cited_paper. Call it before cited_paper.",
    effect: "read",
    availability: "local-only",
    inputSchema: { type: "object", additionalProperties: false, required: ["citation"], properties: {
      citation: { type: "integer", minimum: 1, maximum: 2000, description: "The citation number on the page." },
      reference: { type: "string", maxLength: 80, description: "The reference label, such as 12, as the visitor or the page gives it. Leave out when the sentence cites one paper." } } },
    execute: getCitation,
  });
  actions.register({
    name: "record_verdict",
    description: "After cited_paper answered, let the page read that answer, check its quote word for word against the paper's text and set the label. Returns the label and the reason.",
    effect: "write",
    availability: "local-only",
    inputSchema: { type: "object", additionalProperties: false, required: ["citation"], properties: {
      citation: { type: "integer", minimum: 1, maximum: 2000, description: "The same citation number as in website_get_citation." },
      reference: { type: "string", maxLength: 80, description: "The same reference as in website_get_citation." } } },
    execute: recordVerdict,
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
