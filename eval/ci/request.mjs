// The request text for one CITEINTEGRITY context, in the same shape the site sends (shared/prompts.js claimRequest + context lines).
import { claimRequest } from "../../shared/prompts.js";

export function ciRequest(r) {
  const claim = r.context.replace(/<\|(?:multi_)?cit\|>/g, "[this paper]").replace(/<\|other_cit\|>/g, "[other work]").replace(/\s+/g, " ").trim();
  const before = (r.before || "").replace(/<\|[a-z_]+\|>/g, "").replace(/\s+/g, " ").trim();
  return claimRequest(claim) +
    (before ? "\nFor context only, the sentence before it: \"" + before.slice(0, 400) + "\"" : "") +
    (r.multi ? "\nAt [this paper] the claim cites several works together, so this paper may be cited for only one part of it." : "");
}
