// Ask the Source: the page. Shows a paper with its citing sentences, the result of asking each cited
// paper's own agent, and runs new checks through the checker agent on the visitor's own AI key.
import { citingPaper, agentFor } from "./lib/citing.js";
import { parseAnswer, decide, verifyQuote } from "./lib/textmatch.js";
import { claimRequest } from "./lib/prompts.js";
import { lookup, fullTextXML, readPaper, sourceUrl, referenceIds } from "./lib/europepmc.js";
import { plain } from "./lib/jats.js";
import { AGENTS_BASE, AGENTS_INDEX } from "./config.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shortUrl = (u) => { try { const x = new URL(u); return x.host + x.pathname.replace(/\/$/, ""); } catch { return u; } };

export const LABELS = {
  supported: { name: "Supported", line: "A cited paper says it. Its quote was found word for word in its text." },
  partial: { name: "Partly supported", line: "A cited paper states part of it. Its quote was found word for word in its text." },
  not_found: { name: "Not in the source", line: "The cited paper's agent did not find it in the paper's text." },
  contradicted: { name: "Contradicted", line: "The cited paper says the opposite. Quote found word for word." },
  unavailable: { name: "Can't check", line: "No open text, no ID to find the paper by, or only an abstract that does not state it." },
  unchecked: { name: "Not checked yet", line: "Nobody has asked the cited paper yet." },
};

export const App = {
  paper: null, results: new Map(), run: null, selected: null, engine: null, booting: null,
  replies: new Map(), sources: new Map(), kinds: new Map(), pending: null, live: false, lastAsk: 0, prev: new Map(), batch: null, liveId: "",
  key: (n, rid) => n + "|" + rid,
};

// ---------- loading ----------
async function getJson(url) { const r = await fetch(url); if (!r.ok) throw new Error(url + " answered " + r.status); return r.json(); }

async function loadPrepared() {
  const [paper, run] = await Promise.all([getJson("data/flagship.json"), getJson("data/recorded.json").catch(() => null)]);
  App.paper = paper; App.run = run;
  for (const [k, v] of Object.entries(run?.results || {})) App.results.set(k, { ...v, recorded: true });
  App.selected = run?.featured || paper.citations[0]?.n;
  App.liveId = "example";
  findPrev(); restoreLive();
}

// Europe PMC's reference list is not always in the paper's order: only take its ID when the titles match.
function sameTitle(a, b) {
  const words = (s) => new Set(String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 3));
  const A = words(a), B = words(b);
  if (A.size < 3 || B.size < 3) return false;
  let hit = 0; for (const w of B) if (A.has(w)) hit++;
  return hit / B.size >= 0.6;
}

// The sentence before each citing sentence, sent along as context ("This was shown by [4]" needs it).
function findPrev() {
  for (const s of App.paper.sections) for (const p of s.paragraphs) {
    let last = "";
    for (const x of p) { if (x.n && last) App.prev.set(x.n, last); last = ((x.text || "").trim().split(/(?<=[.!?])\s+(?=[A-Z(])/).pop() || ""); }
  }
}

// Live checks on a live paper survive a reload: they are kept in this browser only.
const storeKey = () => "ats:v1:" + App.liveId;
function saveLive() {
  try { localStorage.setItem(storeKey(), JSON.stringify([...App.results].filter(([, v]) => !v.recorded))); } catch { /* storage full or blocked */ }
}
function restoreLive() {
  try {
    for (const [k, v] of JSON.parse(localStorage.getItem(storeKey()) || "[]")) {
      const r = App.paper.refs[k.slice(k.indexOf("|") + 1)];
      if (r?.agent && v.target === targetOf(r)) App.results.set(k, v); // only if it asked the same paper
    }
  } catch { /* ignore */ }
}
const targetOf = (r) => (r.agent.kind === "library" ? "lib:" + r.agent.id : r.agent.url);

async function loadLive(id) {
  App.live = true; App.liveId = id.trim().toLowerCase();
  status("Looking the paper up in Europe PMC…");
  const info = await lookup(id);
  if (!info) throw new Error("Europe PMC does not know " + id + ".");
  if (info.pmcid) App.liveId = info.pmcid.toLowerCase();
  if (!info.openAccess) throw new Error("“" + info.title + "” has no open-access full text in Europe PMC, so its citations cannot be read here.");
  status("Reading its full text and references…");
  const [xml, index] = await Promise.all([fullTextXML(info.pmcid), getJson(AGENTS_INDEX).catch(() => ({ papers: {}, library: AGENTS_BASE + "library/oa_library" }))]);
  App.paper = citingPaper(xml, index);
  // References with no PMCID, PMID or DOI in the paper's own list: take the PMID Europe PMC matched for the same position.
  const missing = Object.values(App.paper.refs).filter((r) => !r.agent);
  if (missing.length && info.pmid) {
    try {
      const byOrder = new Map((await referenceIds(info.pmid)).map((x) => [x.order, x]));
      for (const r of missing) {
        const x = byOrder.get(r.order);
        if (!x?.pmid || (r.year && x.year && r.year !== x.year) || !sameTitle(r.title || r.text, x.title)) continue;
        r.pmid = x.pmid; r.idFrom = "Europe PMC's reference list"; if (!r.title) r.title = x.title;
        r.agent = agentFor(r, index);
      }
    } catch { /* keep them as can't check */ }
  }
  if (!App.paper.citations.length) throw new Error("No citing sentences found in this paper's text.");
  App.selected = App.paper.citations[0].n;
  findPrev(); restoreLive();
}

function status(text) { const el = $("#load-status"); if (el) { el.textContent = text || ""; el.hidden = !text; } }

// ---------- status of a citing sentence ----------
export function sentenceStatus(c) {
  const refs = c.refs.filter((r) => App.paper.refs[r]);
  const res = refs.map((r) => App.results.get(App.key(c.n, r))).filter(Boolean);
  if (res.some((x) => x.label === "supported")) return "supported";
  if (res.some((x) => x.label === "partial")) return "partial";
  if (res.some((x) => x.label === "contradicted")) return "contradicted";
  const open = refs.filter((r) => App.paper.refs[r].agent && !App.results.has(App.key(c.n, r)));
  if (open.length) return "unchecked";
  if (!res.length || res.every((x) => x.label === "unavailable")) return "unavailable";
  return "not_found";
}

function counts() {
  const c = { supported: 0, partial: 0, not_found: 0, contradicted: 0, unavailable: 0, unchecked: 0 };
  c.partialAbstract = 0;
  for (const x of App.paper.citations) {
    const s = sentenceStatus(x); c[s]++;
    if (s === "partial" && x.refs.every((r) => { const v = App.results.get(App.key(x.n, r)); return !v || v.label !== "partial" || v.basis === "abstract"; })) c.partialAbstract++;
  }
  return c;
}

// ---------- rendering ----------
function renderHead() {
  const m = App.paper.meta;
  document.title = m.title + " · Ask the Source";
  $("#paper-kind").textContent = App.live ? "A paper, opened live from Europe PMC" : "A real review, checked by the papers it cites";
  $("#paper-title").textContent = m.title;
  const by = [m.authors.slice(0, 3).join(", ") + (m.authors.length > 3 ? " et al." : ""), m.journal, m.year].filter(Boolean).join(" · ");
  const src = sourceUrl({ pmcid: m.ids.pmcid, pmid: m.ids.pmid, doi: m.ids.doi });
  $("#paper-byline").innerHTML = esc(by) + (src ? ' · <a href="' + esc(src) + '">Europe PMC</a>' : "") + (m.license ? ' · <a href="' + esc(m.license.startsWith("http") ? m.license : "https://creativecommons.org/licenses/") + '">' + esc(m.license.startsWith("http") ? "CC licence" : m.license) + "</a>" : "");
  const c = counts();
  const checked = c.supported + c.partial + c.not_found + c.contradicted;
  const h = $("#headline");
  const bad = c.not_found + c.contradicted;
  const sub = () => '<span class="sub">' + [[c.supported, "fully"], [c.partial, "in part" + (c.partialAbstract ? " (" + c.partialAbstract + " read from an abstract only)" : "")], [c.not_found, "not in the source"], [c.contradicted, "contradicted"], [c.unavailable, "can't be checked"], [c.unchecked, "not checked yet"]].filter(([v]) => v).map(([v, t]) => v + " " + t).join(" · ") + "</span>" + batchBar(c);
  if (checked >= 5) {
    h.innerHTML = '<span class="big">' + c.supported + " of " + checked + "</span> checked citing sentences are fully backed by a paper they cite. " + c.partial + " more only in part." +
      (c.not_found ? ' <span class="flag">' + c.not_found + (c.not_found === 1 ? " is" : " are") + " not in the source.</span>" : "") +
      (c.contradicted ? ' <span class="flag red">' + c.contradicted + " contradicted by the paper.</span>" : "") + sub();
  } else if (checked) {
    h.innerHTML = '<span class="big">' + checked + " of " + App.paper.citations.length + "</span> citing sentences checked so far. Check more for a fair picture." + sub();
  } else {
    h.innerHTML = '<span class="big">' + App.paper.citations.length + "</span> citing sentences. Click one, then ask the paper it cites." +
      '<span class="sub">' + (c.unavailable ? c.unavailable + " cite papers with no open text or ID. " : "") + "Checks run in your browser.</span>" + batchBar(c);
  }
  for (const li of document.querySelectorAll(".legend li")) li.hidden = !c[li.querySelector("i").className.split("s-")[1]];
  const run = App.run;
  $("#run-note").innerHTML = App.live ? "Live paper. Nothing recorded: every result here comes from a check you run." :
    run ? "Recorded run: every check below ran in this page's real pipeline on " + esc(run.date) + ", model " + esc(run.model) + ". Click any sentence for the exact request, answer and quote. Re-run any of them live." + (run.request_rule ? " Each request carried the sentence before the claim, for context." : "") + (run.basis_rule ? " Where only an abstract was open and it did not state the claim, the mark is grey (can't check), not orange." : "") : "";
}

function renderStrip() {
  const el = $("#strip");
  el.innerHTML = App.paper.citations.map((c) => {
    const s = sentenceStatus(c);
    return '<button class="cell s-' + s + (c.n === App.selected ? " on" : "") + '" data-n="' + c.n + '" title="Citation ' + c.n + ": " + esc(LABELS[s].name) + '" aria-label="Citation ' + c.n + ", " + esc(LABELS[s].name) + '"></button>';
  }).join("");
}

function renderReader() {
  const el = $("#reader");
  // Sections with no citations (usually the abstract) start folded, so the first screen shows checked sentences.
  el.innerHTML = App.paper.sections.map((s) => (!s.paragraphs.length || s.paragraphs.some((p) => p.some((x) => x.n)) ? '<section class="sec"><h3>' + esc(s.name) + "</h3>" : '<details class="sec"><summary><h3>' + esc(s.name) + "</h3></summary>") + s.paragraphs.map((p) => "<p>" + p.map((x) => {
    if (!x.n) return esc(x.text) + " ";
    const c = App.paper.citations[x.n - 1];
    const st = sentenceStatus(c);
    return '<mark class="cite s-' + st + (x.n === App.selected ? " on" : "") + '" data-n="' + x.n + '" tabindex="0" role="button" aria-label="Citation ' + x.n + ", " + esc(LABELS[st].name) + '">' + esc(x.text) + "</mark> ";
  }).join("") + "</p>").join("") + (!s.paragraphs.length || s.paragraphs.some((p) => p.some((x) => x.n)) ? "</section>" : "</details>")).join("");
}

function refLine(r) {
  return [r.label ? "[" + r.label + "]" : "", r.firstAuthor, r.year].filter(Boolean).join(" ");
}

function renderDetail() {
  const el = $("#detail");
  const c = App.paper.citations.find((x) => x.n === App.selected);
  if (!c) { el.innerHTML = ""; return; }
  const st = sentenceStatus(c);
  const shown = App.paper.sections.flatMap((s) => s.paragraphs.flat()).find((x) => x.n === c.n)?.text || c.sentence;
  el.innerHTML = '<div class="d-head"><p class="k">Citation ' + c.n + " · " + esc(c.section) + '</p><button class="close" aria-label="Close">×</button></div>' +
    '<p class="chip s-' + st + '">' + esc(LABELS[st].name) + "</p>" +
    '<blockquote class="claim">' + esc(shown) + "</blockquote>" +
    '<p class="k">' + (c.refs.length === 1 ? "The paper it cites" : "The " + c.refs.length + " papers it cites") + "</p>" +
    c.refs.map((rid) => refCard(c, rid)).join("");
  for (const node of el.querySelectorAll("[data-qcheck]")) recheck(node);
}

function refCard(c, rid) {
  const r = App.paper.refs[rid];
  const res = App.results.get(App.key(c.n, rid));
  const st = res ? res.label : r.agent ? "unchecked" : "unavailable";
  const link = r.pmcid ? "https://europepmc.org/article/PMC/" + r.pmcid : r.pmid ? "https://pubmed.ncbi.nlm.nih.gov/" + r.pmid + "/" : r.doi ? "https://doi.org/" + r.doi : "";
  let h = '<article class="ref"><header><span class="chip s-' + st + '">' + esc(LABELS[st].name) + '</span><span class="ref-name">' + esc(refLine(r)) + "</span></header>" +
    '<p class="ref-title">' + (link ? '<a href="' + esc(link) + '">' + esc(r.title || "Untitled reference") + "</a>" : esc(r.title || "Untitled reference")) + "</p>";
  if (!r.agent) return h + '<p class="muted">No PMCID, PMID or DOI in the reference list, so no agent can be found for this paper.</p></article>';
  const folder = r.agent.url.replace(/[^/]+$/, "");
  h += '<p class="agent">' + (r.agent.kind === "paper" ? "The paper's own agent" : "Library agent (reads Europe PMC)") + ' · <a href="' + esc(folder) + '">' + esc(shortUrl(folder)) + "</a>" + (r.idFrom ? " · ID from " + esc(r.idFrom) : "") + "</p>";
  if (res?.noModel) {
    h += '<p class="qcheck">' + esc(res.reason) + ".</p>";
  } else if (res) {
    const where = res.basis === "abstract" ? "the paper's abstract (its full text is not open)" : "the paper's text";
    if (res.quote) {
      h += '<blockquote class="quote">' + esc(res.quote) + "</blockquote>" +
        '<p class="qcheck" data-qcheck data-n="' + c.n + '" data-rid="' + esc(rid) + '">' + (res.quoteOk ? "Quote found word for word in " + where + "." : "Quote not found in " + where + ", so the agent's verdict does not count.") + "</p>";
    } else if (res.basis === "abstract") h += '<p class="qcheck">Only the abstract is open, and it does not state this. The full paper might.</p>';
    if (res.why) h += '<p class="why"><span class="k">Agent</span> ' + esc(res.why) + "</p>";
    h += '<details><summary>Exact request and answer</summary><p class="k">Sent to ' + esc(shortUrl(res.agent || r.agent.url)) + '</p><pre>' + esc(res.request || "") + '</pre><p class="k">Answer</p><pre>' + esc(res.reply || "") + "</pre>" +
      (res.searches?.length ? '<p class="k">It searched its text for</p><pre>' + esc(res.searches.join("\n")) + "</pre>" : "") + "</details>" +
      '<p class="prov">' + (res.recorded ? "Recorded run · " + esc(App.run?.model || "") + " · " + esc(App.run?.date || "") : "Live run · " + esc(res.model || "") + " · just now") + "</p>";
  }
  h += '<button class="ask" data-ask data-n="' + c.n + '" data-rid="' + esc(rid) + '">' + (res ? "Ask it again, live" : "Ask this paper live") + "</button></article>";
  return h;
}

// Re-check a shown quote in the visitor's browser against the paper's own text.
async function recheck(node) {
  const n = +node.dataset.n, rid = node.dataset.rid;
  const res = App.results.get(App.key(n, rid)); const r = App.paper.refs[rid];
  if (!res?.quote || !r?.agent) return;
  try {
    const text = await sourceText(r);
    const v = verifyQuote(res.quote, text);
    node.classList.toggle("ok", v.ok); node.classList.toggle("bad", !v.ok);
    const where = App.kinds.get(sourceKey(r)) === "abstract" ? "the paper's abstract" : "the paper's text";
    node.textContent = (v.ok ? "✓ Found word for word in " + where + ". Checked by code in your browser just now" : "✗ Not in " + where + ", so the agent's verdict does not count. Checked by code in your browser just now") + (r.agent.kind === "paper" ? " (text.json)." : " (Europe PMC).");
  } catch { /* keep the stored line */ }
}

const sourceKey = (r) => (r.agent.kind === "paper" ? r.agent.text : "lib:" + r.agent.id);
export function sourceText(r) {
  const k = sourceKey(r);
  if (!App.sources.has(k)) {
    // Remember whether the text is the full paper or only its abstract: the label depends on it.
    const p = r.agent.kind === "paper" ? getJson(r.agent.text).then((x) => { App.kinds.set(k, x.textKind || "full"); return plain(x); })
      : readPaper(r.agent.id).then((x) => { App.kinds.set(k, x?.textKind || "none"); return x ? plain(x) : ""; });
    App.sources.set(k, p.catch((e) => { App.sources.delete(k); throw e; }));
  }
  return App.sources.get(k);
}

export function renderAll() { renderHead(); renderStrip(); renderReader(); renderDetail(); }

export function select(n, { scroll = true } = {}) {
  App.selected = +n;
  for (const x of document.querySelectorAll(".cite.on, .cell.on")) x.classList.remove("on");
  for (const x of document.querySelectorAll('[data-n="' + n + '"].cite, [data-n="' + n + '"].cell')) x.classList.add("on");
  renderDetail();
  $("#detail").classList.add("open");
  const m = document.querySelector('.cite[data-n="' + n + '"]');
  if (scroll && m) m.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// ---------- the checker agent (browser runtime, visitor's own key) ----------
export async function bootAgent() {
  if (App.engine) return App.engine;
  if (App.booting) return App.booting;
  App.booting = (async () => {
    const base = new URL("./", location.href).href;
    const { boot } = await import("./runtime/index.js");
    const rec = window.__ATS_RECORDER__;
    const booted = await boot("#agent-app", { originUrl: base, sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", base).href,
      ...(rec ? { byokKey: rec.key, router: rec.router, model: rec.model } : {}) });
    const e = booted.engine;
    App.engine = e;
    // Keep each paper agent's whole answer, so the verdict is set from what the paper said,
    // not from the checker model's retelling of it.
    const resolve = e.resolveRemote.bind(e);
    e.resolveRemote = async (...a) => {
      const s = await resolve(...a);
      if (!s.__ats) {
        s.__ats = true;
        const invoke = s.invoke.bind(s);
        s.invoke = async (req, o) => {
          const out = await invoke(req, o);
          const text = typeof out === "string" ? out : out?.text ?? "";
          App.replies.set(s.base + "/" + s.network.name, { text, request: req?.user_message?.text || "" });
          return out;
        };
      }
      return s;
    };
    // Name the paper on the consent card instead of the slot.
    const consent = e.onConsent;
    e.onConsent = (info) => {
      if (info?.peerLabel === "cited_paper" && App.pending) info = { ...info, peerLabel: "Agent of “" + App.pending.title.slice(0, 70) + (App.pending.title.length > 70 ? "…" : "") + "”" };
      return rec ? "always" : consent ? consent(info) : "allow";
    };
    const needsKey = !e.mockLLM && !e.publisherFundedLLM && (!e.byokKey || e.byokKey === "demo");
    $("#agent-status").textContent = needsKey ? "Add your own AI provider key in ⚙ AI model settings below. It stays in this browser; checks run here, on your key." : "Ready. Click “Ask this paper live” on any citation, or type a request." + (e.publisherFundedLLM ? " This site pays for the model; add your own key in ⚙ to use yours." : "");
    return e;
  })();
  try { return await App.booting; } catch (err) { App.booting = null; $("#agent-status").textContent = "The checker agent could not load: " + err.message; throw err; }
}

export function openAgent() {
  document.body.classList.add("agent-open");
  $("#agent").setAttribute("aria-hidden", "false");
  return bootAgent();
}

async function ask(n, rid) {
  if (App.batch) return;
  if (Date.now() - App.lastAsk < 4000) return; // one ask per click, even on a double click
  App.lastAsk = Date.now();
  await runOne(n, rid);
}

// One check: a reference whose text the library cannot open is marked grey in code, without a model call.
// Each check starts a fresh chat, so one paper's answer never leaks into the next request.
async function runOne(n, rid) {
  const e = await openAgent();
  const needsKey = !e.mockLLM && !e.publisherFundedLLM && (!e.byokKey || e.byokKey === "demo");
  if (needsKey) { $("#agent-status").textContent = "To ask the paper live, add your own AI provider key in ⚙ AI model settings below, then press the button again. The key stays in this browser."; return false; }
  const r = App.paper.refs[rid];
  if (r.agent?.kind === "library") {
    let text = null;
    try { text = await sourceText(r); } catch { text = null; }
    if (text === "") {
      App.results.set(App.key(n, rid), { label: "unavailable", reason: "Europe PMC has no open text or abstract for this paper, so no agent was asked", basis: "none", target: targetOf(r), noModel: true, quote: "", why: "", reply: "", request: "", agent: r.agent.url, model: "no model needed", at: new Date().toISOString(), recorded: false });
      saveLive(); renderHead(); renderStrip(); renderReader(); select(n, { scroll: false });
      return true;
    }
  }
  const nc = $("#ns-newchat"); if (nc) nc.click();
  const input = $("#ns-input"); const send = $("#ns-send");
  if (!input || !send) return false;
  input.value = "Check citation " + n + ", reference " + (r.label || rid) + ".";
  send.click();
  return true;
}

// Check every unchecked reference on the page, one after another. "Always allow" on the first consent card covers the rest.
function batchBar(c) {
  if (App.batch) return '<span class="batch">Checking ' + App.batch.at + " of " + App.batch.total + "… <button type=\"button\" data-batch>Stop</button></span>";
  const todo = openPairs().length;
  return todo ? '<span class="batch"><button type="button" data-batch>Check all ' + todo + " unchecked references</button> one after another, about 10 to 60 s each.</span>" : "";
}
function openPairs() {
  return App.paper.citations.flatMap((c) => c.refs.filter((r) => App.paper.refs[r]?.agent && !App.results.has(App.key(c.n, r))).map((r) => [c.n, r]));
}
async function checkAll() {
  const todo = openPairs();
  if (!todo.length) return;
  App.batch = { at: 0, total: todo.length, stop: false };
  try {
    for (const [n, rid] of todo) {
      if (App.batch.stop) break;
      App.batch.at++; renderHead();
      if (!(await runOne(n, rid))) break;
      const t0 = Date.now();
      while (!App.results.has(App.key(n, rid)) && Date.now() - t0 < 180000 && !App.batch.stop) await new Promise((ok) => setTimeout(ok, 700));
      await new Promise((ok) => setTimeout(ok, 1500)); // let the agent finish its reply
    }
  } finally { App.batch = null; renderHead(); }
}

// ---------- actions the checker agent calls (see checker-actions.js) ----------
function findRef(c, ref) {
  const want = String(ref ?? "").trim().replace(/^\[|\]$/g, "");
  if (!want) return c.refs.length === 1 ? c.refs[0] : null;
  return c.refs.find((rid) => rid === want || App.paper.refs[rid]?.label === want) || null;
}

export async function getCitation({ citation, reference }) {
  if (!App.paper) return { ok: false, reason: "No paper is open on the page yet." };
  const c = App.paper.citations.find((x) => x.n === +citation);
  if (!c) return { ok: false, reason: "There is no citation " + citation + ". This paper has citations 1 to " + App.paper.citations.length + "." };
  const refs = c.refs.map((rid) => ({ reference: App.paper.refs[rid].label || rid, title: App.paper.refs[rid].title, has_agent: !!App.paper.refs[rid].agent }));
  const rid = findRef(c, reference);
  if (!rid) return { ok: false, reason: "Citation " + c.n + " cites " + refs.length + " references. Say which one to check.", citation: c.n, sentence: c.sentence, references: refs };
  const r = App.paper.refs[rid];
  if (!r.agent) return { ok: false, reason: "Reference " + (r.label || rid) + " has no PMCID, PMID or DOI, so no agent can be found for it.", citation: c.n, sentence: c.sentence };
  const request = claimRequest(c.sentence, r.agent.kind === "library" ? r.agent.id : "") +
    (App.prev.get(c.n) ? "\nFor context only, the sentence before it: \"" + App.prev.get(c.n).replace(/⟦[^⟧]*⟧/g, "").slice(0, 400) + "\"" : "") +
    (c.refs.length > 1 ? "\nThe claim cites " + c.refs.length + " works together, so this paper may be cited for only one part of it." : "");
  const e = App.engine;
  e.top.network.setLink("cited_paper", r.agent.url);
  e.runtimeAllowedPeers.add(new URL(r.agent.url).origin);
  App.replies.delete(r.agent.url);
  App.pending = { n: c.n, rid, url: r.agent.url, request, title: r.title || r.label };
  select(c.n, { scroll: false });
  return { ok: true, citation: c.n, section: c.section, sentence: c.sentence, reference: r.label || rid, paper: r.title, year: r.year,
    agent: shortUrl(r.agent.url), agent_kind: r.agent.kind === "paper" ? "the paper's own agent" : "the open-access library agent", request };
}

export async function recordVerdict({ citation, reference }) {
  const c = App.paper?.citations.find((x) => x.n === +citation);
  const rid = c && findRef(c, reference);
  if (!c || !rid) return { ok: false, reason: "Unknown citation or reference. Call website_get_citation first." };
  const r = App.paper.refs[rid];
  const got = App.replies.get(r.agent?.url);
  if (!got) return { ok: false, reason: "No answer from that paper's agent arrived in this message. Call website_get_citation, then cited_paper, then this." };
  const ans = parseAnswer(got.text);
  let src = "";
  try { src = await sourceText(r); } catch { src = ""; }
  const d = decide(ans, src);
  const basis = App.kinds.get(sourceKey(r)) || "";
  // Not found in an abstract is not evidence the paper lacks it: the full text may say it.
  if (basis === "abstract" && d.label === "not_found") { d.label = "unavailable"; d.reason = "only the abstract is open, and it does not state this"; }
  const res = { label: d.label, reason: d.reason, quoteOk: d.quoteOk, basis, verdict: ans.verdict, quote: ans.quote && ans.quote.toUpperCase() !== "NONE" ? ans.quote : "", why: ans.why,
    reply: got.text, request: got.request, agent: r.agent.url, target: targetOf(r), model: App.engine?.modelOverride || (App.engine?.publisherFundedLLM ? "the site's small model" : "your model"), at: new Date().toISOString(), recorded: false };
  App.results.set(App.key(c.n, rid), res); saveLive();
  renderHead(); renderStrip(); renderReader(); select(c.n, { scroll: false });
  return { ok: true, label: LABELS[d.label].name, reason: d.reason, quote: d.quoteOk ? res.quote : "", paper: r.title, agent_said: ans.verdict || "no clear verdict" };
}

export function listCitations() {
  const out = App.paper.citations.map((c) => ({ citation: c.n, section: c.section, status: LABELS[sentenceStatus(c)].name, references: c.refs.map((r) => App.paper.refs[r].label || r).join(", "), sentence: c.sentence.slice(0, 160) }));
  return { paper: App.paper.meta.title, counts: counts(), citations: out.slice(0, 120) };
}

// ---------- the measurement (numbers.json, written by eval/score.mjs) ----------
const COND = {
  title: "Claim and the cited paper's title only",
  full: "Whole abstract in one prompt (strongest baseline)",
  agent: "Ask the paper's agent, then check the quote (this site)",
};
async function renderProof() {
  let n;
  try { n = await getJson("data/numbers.json"); } catch { $("#proof-lead").textContent = "The measurement could not be loaded."; return; }
  const c = n.conditions, a = n.conditions_partly_as_support || {};
  const pct = (x) => (Math.round(x * 1000) / 10).toLocaleString("en", { minimumFractionDigits: 1 }) + "%";
  const ci = (v) => pct(v[0]) + "–" + pct(v[1]);
  const bars = (metric, title, note) => "<h3>" + esc(title) + '</h3><div class="bars">' + Object.keys(COND).filter((k) => c[k]).map((k) =>
    "<span>" + esc(COND[k]) + '</span><span class="track"><span class="bar' + (k === "agent" ? " us" : "") + '" style="width:' + Math.max(0.6, c[k][metric] * 100) + '%"></span></span><span class="v">' + pct(c[k][metric]) + "</span>").join("") + "</div>" +
    (note ? '<p class="fine">' + note + "</p>" : "");
  $("#proof-lead").textContent = "A green mark was wrong for " + c.agent.false_support + " of " + c.agent.not_supported_pairs + " claim–paper pairs where the paper does not support the claim (" + pct(c.agent.false_support_rate) +
    "). Judging from the title alone, the same model said “supported” wrongly " + pct(c.title.false_support_rate) + " of the time. Asking the paper's agent was as safe as reading the whole abstract (" + pct(c.full.false_support_rate) + "), and every green carries a quote that you can check.";
  $("#proof-chart").innerHTML =
    bars("false_support_rate", "Says “supported” when the paper does not support it", "Lower is better. 95% intervals: " + Object.keys(COND).map((k) => esc(COND[k].split(" (")[0].toLowerCase()) + " " + ci(c[k].false_support_ci95)).join("; ") + ".") +
    bars("accuracy", "Gives the expert's label (supported, contradicted, or not in the source)", "95% intervals: " + Object.keys(COND).map((k) => esc(COND[k].split(" (")[0].toLowerCase()) + " " + ci(c[k].accuracy_ci95)).join("; ") + ". The agent does not beat reading the whole abstract on accuracy; the intervals overlap.");
  $("#proof-fine").innerHTML = esc(n.dataset) + ". Model " + esc(n.model) + ", same answer format in every condition, code version " + esc(n.code_version) + "." +
    (a.agent ? " If a light-green “partly” also counts as supported, the false-support rate is " + pct(a.agent.false_support_rate) + " for the agent and " + pct(a.full.false_support_rate) + " for the whole abstract: SciFact's claims are single findings, so “partly” usually means not supported." : "") +
    ' Script and raw answers: <a href="https://github.com/ToukoUrsin/ask-the-source/tree/main/eval">eval/</a>.';
}

// ---------- start ----------
function wire() {
  document.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-ask], [data-batch], .cite, .cell, .close, [data-open-agent], [data-close-agent]");
    if (!t) return;
    if (t.matches("[data-batch]")) return App.batch ? (App.batch.stop = true) : checkAll();
    if (t.matches("[data-ask]")) return ask(+t.dataset.n, t.dataset.rid);
    if (t.matches(".cite, .cell")) return select(+t.dataset.n, { scroll: t.matches(".cell") });
    if (t.matches(".close")) return $("#detail").classList.remove("open");
    if (t.matches("[data-open-agent]")) return openAgent();
    if (t.matches("[data-close-agent]")) { document.body.classList.remove("agent-open"); $("#agent").setAttribute("aria-hidden", "true"); }
  });
  document.addEventListener("keydown", (ev) => {
    const t = ev.target.closest?.(".cite");
    if (t && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); select(+t.dataset.n, { scroll: false }); }
  });
  $("#open-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const v = $("#open-id").value.trim();
    if (v) location.search = "?paper=" + encodeURIComponent(v);
    else { status("Paste a PMCID, PMID or DOI first, for example PMC12855117."); window.scrollTo({ top: 0 }); $("#open-id").focus(); }
  });
}

async function start() {
  wire();
  const id = new URLSearchParams(location.search).get("paper");
  if (id) $("#paper-kind").textContent = "Opening a paper from Europe PMC…";
  try {
    if (id) await loadLive(id); else await loadPrepared();
    status("");
    renderAll();
    document.body.classList.add("ready");
    renderProof();
  } catch (err) {
    status(err.message + " Try another PMCID, PMID or DOI.");
    $("#paper-title").textContent = "Couldn't open that paper";
    $("#paper-kind").innerHTML = '<a href="./">Go back to the example review</a>';
    document.body.classList.add("ready", "failed");
  }
}
start();
