// Quote check: does a quoted sentence really appear in the source text?
// Deterministic code, no model. Used by the site, the paper agents' bridge, the kit and the eval.

/** Normalize text so that whitespace, quote marks, dashes and case differences do not matter. */
export function normalize(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\[[0-9,\s\u2013-]+\]/g, " ")   // in-text citation brackets like [12, 14-16]
    .toLowerCase()
    .replace(/[^a-z0-9%.,;:()'"\-<>=+/ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Strip wrapping quote marks and a trailing period the model may add. */
function clean(quote) {
  return normalize(quote).replace(/^["'\s]+|["'\s]+$/g, "").replace(/\.$/, "").trim();
}

export const MIN_QUOTE_CHARS = 25;

/**
 * Check one quote against the source text.
 * A quote may contain "..." to skip words; every piece must appear in order.
 * @returns {{ok: boolean, reason: string}}
 */
export function verifyQuote(quote, sourceText) {
  const q = clean(quote);
  if (!q || q === "none") return { ok: false, reason: "no quote" };
  const src = normalize(sourceText);
  const pieces = q.split(/\s*(?:\.\.\.|\u2026)\s*/).map((p) => p.trim()).filter(Boolean);
  const total = pieces.reduce((n, p) => n + p.length, 0);
  if (total < MIN_QUOTE_CHARS) return { ok: false, reason: "quote too short to check" };
  let at = 0;
  for (const piece of pieces) {
    const i = src.indexOf(piece, at);
    if (i < 0) return { ok: false, reason: "not in the source text" };
    at = i + piece.length;
  }
  return { ok: true, reason: "found word for word in the source" };
}

/** Parse the paper agent's three-line answer. Tolerant of extra text and casing. */
export function parseAnswer(text) {
  const t = String(text || "");
  const v = (t.match(/VERDICT\s*:\s*\**\s*([a-z_ ]+)/i) || [])[1] || "";
  const quote = (t.match(/QUOTE\s*:\s*([\s\S]*?)(?:\n\s*WHY\s*:|$)/i) || [])[1] || "";
  const why = (t.match(/WHY\s*:\s*([\s\S]*)$/i) || [])[1] || "";
  const vv = v.toLowerCase().replace(/\s+/g, "_");
  const verdict = vv.startsWith("backs_loose") ? "partly" : vv.startsWith("backs") ? "supports" : vv.startsWith("does_not_back") ? "does_not_say"
    : vv.startsWith("support") ? "supports"
    : vv.startsWith("part") ? "partly"
    : vv.startsWith("contradict") ? "contradicts"
    : vv.startsWith("does_not") || vv.startsWith("not") ? "does_not_say" : "";
  return { verdict, quote: quote.trim().replace(/^"|"$/g, "").trim(), why: why.trim() };
}

/**
 * The final label, decided by code from the agent's verdict and the quote check.
 * supports/partly/contradicts count only with a quote found word for word in the source.
 * @returns {{label: "supported"|"partial"|"contradicted"|"not_found"|"unavailable", quoteOk: boolean, reason: string}}
 */
export function decide({ verdict, quote }, sourceText) {
  if (!sourceText) return { label: "unavailable", quoteOk: false, reason: "the source text could not be read" };
  const check = verifyQuote(quote, sourceText);
  if (verdict === "supports" && check.ok) return { label: "supported", quoteOk: true, reason: check.reason };
  if (verdict === "partly" && check.ok) return { label: "partial", quoteOk: true, reason: check.reason };
  if (verdict === "contradicts" && check.ok) return { label: "contradicted", quoteOk: true, reason: check.reason };
  if (verdict === "supports" || verdict === "partly" || verdict === "contradicts") {
    return { label: "not_found", quoteOk: false, reason: "the agent's quote " + check.reason + ", so its verdict does not count" };
  }
  return { label: "not_found", quoteOk: check.ok, reason: "the source does not state it" };
}
