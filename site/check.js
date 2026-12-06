// One citation check, run by page code (not by a model): ask the cited paper's own agent on its own site
// three times in parallel through the agentic-web runtime, check each quote word for word, take the majority,
// then check the winning quote again against an independent copy of the paper (Europe PMC, fetched by this page)
// and the paper agent's text against the SHA-256 published in the agent index.
// This is the method measured on the CITEINTEGRITY test set (eval/ci, condition agent3v3).
import { parseAnswer, decide, verifyQuote } from "./lib/textmatch.js";
import { readPaper } from "./lib/europepmc.js";
import { plain } from "./lib/jats.js";

export const VOTES = 3;
const backed = (l) => l === "supported" || l === "partial";

const texts = new Map();   // agent text url -> Promise<{raw, paper, sha256}>
const epmc = new Map();    // paper id -> Promise<paper|null>

async function sha256Hex(buf) {
  const d = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Nothing may hang a check: a slow Europe PMC or model call ends as a counted error after this long.
export const ANSWER_MS = 180000;
function within(p, ms, why) {
  let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(why)), ms); })]).finally(() => clearTimeout(t));
}

/** The paper agent's own copy (text.json on its site), with its hash. */
export function agentText(url) {
  if (!texts.has(url)) {
    const p = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error("text.json answered " + r.status);
      const buf = await r.arrayBuffer();
      return { paper: JSON.parse(new TextDecoder().decode(buf)), sha256: await sha256Hex(buf) };
    });
    texts.set(url, p.catch((e) => { texts.delete(url); throw e; }));
  }
  return texts.get(url);
}

/** Europe PMC's copy, fetched by this page, not by the paper agent's site. */
export function europePmcCopy(id) {
  const k = String(id).toLowerCase();
  if (!epmc.has(k)) epmc.set(k, readPaper(id).catch((e) => { epmc.delete(k); throw e; }));
  return epmc.get(k);
}

/** Majority of the answers on backed / not backed (as in the eval); the shown label is the most common one on the winning side. */
export function majority(all) {
  const votes = all.filter((v) => !v.error);
  if (!votes.length) return { label: "unavailable", pick: all[0], agree: 0, of: all.length };
  const nb = votes.filter((v) => backed(v.label)).length;
  const isBacked = nb * 2 === votes.length ? backed(votes[0].label) : nb * 2 > votes.length;
  const side = votes.filter((v) => backed(v.label) === isBacked);
  const count = {}; for (const v of side) count[v.label] = (count[v.label] || 0) + 1;
  const label = side.map((v) => v.label).sort((a, b) => count[b] - count[a])[0];
  const pick = side.find((v) => v.label === label && v.quoteOk) || side.find((v) => v.label === label);
  return { label, pick, agree: side.length, of: votes.length };
}

/**
 * engine: the booted runtime engine. agent: {kind, url3|url, id, text, sha256}. request: the exact text sent.
 * srcText: () => Promise<{text, kind}> the text the quote is checked against first (the agent's own copy, or Europe PMC for the library agent).
 * Returns {declined} or a result object.
 */
export async function askPaper(engine, { agent, request, label, srcText, onProgress }) {
  const url = agent.url3 || agent.url;
  const host = new URL(url).host;
  engine.runtimeAllowedPeers?.add(new URL(url).origin);
  const decision = await engine.requestConsent({ kind: "network", peerLabel: label || host, peerOrigin: host, requestText: request,
    est: { totalTokens: 0, costText: engine.publisherFundedLLM ? "paid by this site" : null } });
  if (decision === "decline") return { declined: true };
  const t0 = performance.now();
  const session = await engine.resolveRemote(url, [], null);
  let done = 0;
  const replies = await Promise.all(Array.from({ length: VOTES }, async () => {
    let text;
    try {
      const out = await within(session.invoke({ user_message: { text: request }, sly_data: {} }), ANSWER_MS, "the paper's agent did not answer within " + ANSWER_MS / 60000 + " minutes");
      text = typeof out === "string" ? out : out?.text ?? "";
    } catch (e) { text = "Error from " + host + ": " + (e?.message || e); }
    onProgress?.(++done, VOTES);
    return text;
  }));
  const ms = Math.round(performance.now() - t0);
  const src = await within(srcText(), ANSWER_MS, "the paper's text did not load").catch(() => ({ text: "", kind: "" }));
  const votes = replies.map((reply) => {
    const ans = parseAnswer(reply); const d = decide(ans, src.text);
    if (src.kind === "abstract" && d.label === "not_found") { d.label = "unavailable"; d.reason = "only the abstract is open, and it does not state this"; }
    return { reply, verdict: ans.verdict, quote: ans.quote && ans.quote.toUpperCase() !== "NONE" ? ans.quote : "", why: ans.why, label: d.label, reason: d.reason, quoteOk: d.quoteOk,
      error: /^Error from /.test(reply) ? reply.slice(0, 300) : "" };
  });
  const errors = votes.filter((v) => v.error).length;
  const m = majority(votes); m.of = votes.length;
  const p = m.pick || votes[0];
  return { label: errors === VOTES ? "unavailable" : m.label, reason: errors === VOTES ? "the paper's agent did not answer: " + votes[0].error : p.reason, quoteOk: p.quoteOk, quote: p.quote, why: p.why, verdict: p.verdict, reply: p.reply,
    votes: votes.map(({ verdict, label, quote, why, quoteOk, error }) => ({ verdict, label, quote, why, quoteOk, error })), agree: m.agree, of: m.of,
    basis: src.kind, request, agent: url, ms, at: new Date().toISOString(), recorded: false };
}

/**
 * The trust checks a caller can run without trusting the paper agent's site:
 *  1. hash: the text.json the agent read has the SHA-256 the open index published for it;
 *  2. independent: the quote is also in Europe PMC's own copy of the paper, fetched by this page;
 *  3. mirror: for a paper agent, how many of the sentences in its text are word for word in Europe PMC's copy,
 *     so the agent's whole text is anchored to a source its site cannot rewrite.
 * Returns {hash: "ok"|"bad"|"none", independent: "ok"|"bad"|"error"|"none", mirror?: {hit, of}}.
 */
export async function trustChecks(agent, quote, paperId) {
  const out = { hash: "none", independent: "none" };
  let mine = null;
  if (agent.kind === "paper" && agent.text) {
    try { const t = await agentText(agent.text); mine = t.paper; out.hash = agent.sha256 ? (t.sha256 === agent.sha256 ? "ok" : "bad") : "none"; out.sha256 = t.sha256; } catch { out.hash = "error"; }
  }
  if (mine && paperId) {
    try {
      const p = await europePmcCopy(paperId);
      if (p?.textKind === "full") {
        const sents = (x) => (x.sections || []).flatMap((s) => s.sentences).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
        const theirs = new Set(sents(p)); const ours = sents(mine);
        out.mirror = { hit: ours.filter((s) => theirs.has(s)).length, of: ours.length };
      }
    } catch { /* the quote check below reports a failed load */ }
  }
  if (quote && paperId) {
    try {
      const p = await europePmcCopy(paperId);
      const txt = p && p.textKind !== "none" ? plain(p) : "";
      // Only a full text can prove a quote absent; an abstract (full text did not load) cannot.
      const found = txt ? verifyQuote(quote, txt).ok : false;
      out.independent = found ? "ok" : p?.textKind === "full" ? "bad" : "error";
      out.independentKind = p?.textKind || "";
    } catch { out.independent = "error"; }
  }
  return out;
}
