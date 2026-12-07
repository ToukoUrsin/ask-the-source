// Ask the Source: the page. Shows a paper with its citing sentences, the result of asking each cited
// paper's own agent, and runs new checks through the checker agent on the visitor's own AI key.
import { citingPaper, agentFor } from "./lib/citing.js";
import { parseAnswer, decide, verifyQuote } from "./lib/textmatch.js";
import { citationRequest } from "./lib/prompts.js";
import { askPaper, trustChecks, agentText, europePmcCopy, VOTES } from "./check.js";
import { lookup, fullTextXML, readPaper, sourceUrl, referenceIds, queryFor } from "./lib/europepmc.js";
import { plain } from "./lib/jats.js";
import { AGENTS_BASE, AGENTS_INDEX } from "./config.js";
import { manuscriptXml, EXAMPLE } from "./manuscript.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shortUrl = (u) => { try { const x = new URL(u); return x.host + x.pathname.replace(/\/$/, ""); } catch { return u; } };

export const LABELS = {
  supported: { name: "Backed", line: "The cited paper states what it is cited for. Its quote was found word for word in its text." },
  partial: { name: "Loosely backed", line: "The cited paper states it, but for a narrower case or with less certainty. Quote found word for word." },
  not_found: { name: "Not backed", line: "The cited paper does not state what it is cited for, according to its own agent." },
  contradicted: { name: "Contradicted", line: "The cited paper says the opposite. Quote found word for word." },
  unavailable: { name: "Can't check", line: "No open text, no ID to find the paper by, or only an abstract that does not state it." },
  unchecked: { name: "Not checked yet", line: "Nobody has asked the cited paper yet." },
};

export const App = {
  paper: null, results: new Map(), run: null, selected: null, engine: null, booting: null,
  replies: new Map(), sources: new Map(), kinds: new Map(), pending: null, live: false, lastAsk: 0, prev: new Map(), batch: null, liveId: "", running: new Map(),
  cases: null, caseLive: new Map(), caseRun: new Map(), lastBatch: null,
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
const storeKey = () => "ats:v3:" + App.liveId;
function saveLive() {
  try { localStorage.setItem(storeKey(), JSON.stringify([...App.results].filter(([, v]) => !v.recorded))); } catch { /* storage full or blocked */ }
}
function restoreLive() {
  try {
    for (const [k, v] of JSON.parse(localStorage.getItem(storeKey()) || "[]")) {
      const r = App.paper.refs[k.slice(k.indexOf("|") + 1)];
      if (r?.agent && v.target === targetOf(r)) { // only if it asked the same paper
        App.results.set(k, v);
        if (v.trust && (v.trust.hash === "pending" || v.trust.independent === "pending")) setTimeout(() => verifyTrust(+k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)), 0);
      }
    }
  } catch { /* ignore */ }
}
const targetOf = (r) => (r.agent.kind === "library" ? "lib:" + r.agent.id : r.agent.url);

async function loadLive(id) {
  App.live = true; App.liveId = id.trim().toLowerCase();
  status("Looking the paper up in Europe PMC…");
  const info = await lookup(id);
  if (!info) throw new Error(queryFor(id)?.kind === "title" ? "Europe PMC found no paper with that title." : queryFor(id) ? "Europe PMC does not know " + id + "." : "That is not a PMCID, PMID, DOI or paper title.");
  if (info.pmcid) App.liveId = info.pmcid.toLowerCase();
  App.byTitle = info.matchedBy === "title";
  if (info.source === "PPR" && !info.openAccess) throw new Error("“" + info.title + "” is a preprint. This site reads citations from published open-access full text in PubMed Central, which this preprint does not have. Open the published version if there is one.");
  if (!info.openAccess) throw new Error("“" + info.title + "” has no open-access full text in Europe PMC, so its citations cannot be read here.");
  status("Reading its full text and references…");
  // Europe PMC can be slow: say so while waiting, and stop with a clear message instead of waiting forever.
  const t0 = Date.now(); let tick;
  const slow = new Promise((_, no) => { tick = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    if (s >= 150) { clearInterval(tick); no(new Error("Europe PMC did not send this paper's full text within 2.5 minutes. It is slow right now: open the paper again in a minute.")); }
    else if (s >= 15) status("Reading its full text and references… Europe PMC is slow right now (" + s + " s). Still waiting.");
  }, 1000); });
  let xml, index;
  try { [xml, index] = await Promise.race([Promise.all([fullTextXML(info.pmcid), getJson(AGENTS_INDEX).catch(() => ({ papers: {}, library: AGENTS_BASE + "library/oa_library" }))]), slow]); }
  finally { clearInterval(tick); }
  App.paper = citingPaper(xml, index); App.index = index;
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

// A pasted manuscript: read by the same code as a published paper; each reference is found in Europe PMC by its IDs or its title.
async function loadManuscript(which) {
  App.live = true; App.manuscript = true;
  let text = "";
  try { text = which === "example" ? EXAMPLE : sessionStorage.getItem("ats:manuscript") || ""; } catch { /* storage blocked */ }
  if (!text.trim()) throw new Error("No manuscript text was found in this tab. Paste it again.");
  const { xml } = manuscriptXml(text);
  let h = 0; for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) | 0;
  App.liveId = "ms-" + (h >>> 0).toString(36);
  const index = await getJson(AGENTS_INDEX).catch(() => ({ papers: {}, library: AGENTS_BASE + "library/oa_library" }));
  App.paper = citingPaper(xml, index);
  if (!App.paper.citations.length) throw new Error("No citing sentences found in the text.");
  const refs = Object.values(App.paper.refs); let done = 0, found = 0;
  const words = (s) => new Set(String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 3));
  const close = (a, b) => { const A = words(a), B = words(b); if (A.size < 3 || B.size < 3) return false; let hit = 0; for (const w of A) if (B.has(w)) hit++; return hit / Math.min(A.size, B.size) >= 0.8; };
  status("Finding the " + refs.length + " references in Europe PMC…");
  const one = async (r) => {
    try {
      const info = r.agent && (r.pmcid || r.pmid) ? null : await lookup(r.doi || r.pmid || r.title);
      if (info && (r.doi || close(r.title, info.title))) {
        Object.assign(r, { pmcid: info.pmcid || r.pmcid, pmid: info.pmid || r.pmid, doi: info.doi || r.doi, title: info.title || r.title, year: r.year || info.year, idFrom: r.doi ? "its DOI" : "a title search in Europe PMC" });
        if (!r.firstAuthor && info.authors) r.firstAuthor = String(info.authors).split(/[ ,]/)[0];
        r.agent = agentFor(r, index);
      }
      if (r.agent) found++;
    } catch { /* stays can't check */ }
    status("Finding the references in Europe PMC… " + (++done) + " of " + refs.length);
  };
  const queue = [...refs]; await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await one(queue.shift()); }));
  App.msFound = { found, of: refs.length };
  App.selected = App.paper.citations[0].n;
  findPrev(); restoreLive();
}

// References a published paper lists with no ID at all: find them in Europe PMC by title after the page is shown, as for drafts.
async function fillMissing() {
  const words = (s) => new Set(String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 3));
  const close = (a, b) => { const A = words(a), B = words(b); if (A.size < 3 || B.size < 3) return false; let hit = 0; for (const w of A) if (B.has(w)) hit++; return hit / Math.min(A.size, B.size) >= 0.8; };
  const todo = Object.values(App.paper.refs).filter((r) => !r.agent && (r.doi || words(r.title).size >= 3)).slice(0, 40);
  if (!todo.length) return;
  const paper = App.paper; let found = 0;
  const one = async (r) => {
    try {
      const info = await lookup(r.doi || r.title);
      if (App.paper !== paper || !info || !(r.doi || close(r.title, info.title))) return;
      Object.assign(r, { pmcid: info.pmcid || r.pmcid, pmid: info.pmid || r.pmid, doi: info.doi || r.doi, title: info.title || r.title, idFrom: r.doi ? "its DOI" : "a title search in Europe PMC" });
      r.agent = agentFor(r, App.index); if (r.agent) found++;
    } catch { /* stays can't check */ }
  };
  const queue = [...todo]; await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await one(queue.shift()); }));
  if (found && App.paper === paper) { renderHead(); renderStrip(); renderReader(); renderDetail(); }
}

function status(text) { const el = $("#load-status"); if (el) { el.textContent = text || ""; el.hidden = !text; } }

const mirrorHtml = (t) => t?.mirror ? '<p class="qcheck' + (t.mirror.hit >= 0.9 * t.mirror.of ? " ok" : "") + '">' + (t.mirror.hit >= 0.9 * t.mirror.of ? "✓ " : "") + t.mirror.hit + " of " + t.mirror.of + " sentences of the agent's text are word for word in Europe PMC's own copy" + (t.mirror.hit >= 0.9 * t.mirror.of ? "." : ": its text differs from Europe PMC's current version.") + "</p>" : "";
const sideWord = (label) => (label === "supported" || label === "partial" ? "say backed" : label === "unavailable" ? "could not check" : "say not backed");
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

// A sentence that judges the cited paper (an error, an omission, a design choice) asks for something a paper rarely says about itself.
const CRITIQUE = /\b(conflicts? with|discrepanc\w*|inconsistent with|unresolved|rather than|did not report|does not report|not reported|fail(?:s|ed) to|mix(?:es|ed)? \w+ with)\b/i;
export const critiques = (sentence) => CRITIQUE.test(sentence || "");

function counts() {
  const c = { supported: 0, partial: 0, not_found: 0, contradicted: 0, unavailable: 0, unchecked: 0 };
  c.partialAbstract = 0; c.critique = 0;
  for (const x of App.paper.citations) {
    const s = sentenceStatus(x); c[s]++;
    if (s === "not_found" && critiques(x.sentence)) c.critique++;
    if (s === "partial" && x.refs.every((r) => { const v = App.results.get(App.key(x.n, r)); return !v || v.label !== "partial" || v.basis === "abstract"; })) c.partialAbstract++;
  }
  return c;
}

// ---------- rendering ----------
function renderHead() {
  const m = App.paper.meta;
  document.title = m.title + " · Ask the Source";
  $("#paper-kind").textContent = App.manuscript ? "A manuscript you pasted (not sent anywhere)" : App.live ? "A paper, opened live from Europe PMC" : "A real review, checked by the papers it cites";
  $("#paper-title").textContent = m.title;
  const by = [m.authors.slice(0, 3).join(", ") + (m.authors.length > 3 ? " et al." : ""), m.journal, m.year].filter(Boolean).join(" · ");
  const src = sourceUrl({ pmcid: m.ids.pmcid, pmid: m.ids.pmid, doi: m.ids.doi });
  $("#paper-byline").innerHTML = esc(by) + (src ? ' · <a href="' + esc(src) + '">Europe PMC</a>' : "") + (m.license ? ' · <a href="' + esc(m.license.startsWith("http") ? m.license : "https://creativecommons.org/licenses/") + '">' + esc(m.license.startsWith("http") ? "CC licence" : m.license) + "</a>" : "");
  const c = counts();
  const checked = c.supported + c.partial + c.not_found + c.contradicted;
  const h = $("#headline");
  const bad = c.not_found + c.contradicted;
  const sub = () => '<span class="sub">' + [[c.supported, "backed"], [c.partial, "loosely" + (c.partialAbstract ? " (" + c.partialAbstract + " read from an abstract only)" : "")], [c.not_found, "not backed"], [c.contradicted, "contradicted"], [c.unavailable, "can't be checked"], [c.unchecked, "not checked yet"]].filter(([v]) => v).map(([v, t]) => v + " " + t).join(" · ") + "</span>" + batchBar(c);
  if (checked >= 5) {
    h.innerHTML = '<span class="big">' + c.supported + " of " + checked + "</span> checked citing sentences are backed by a paper they cite. " + c.partial + " more only loosely." +
      (c.not_found ? ' <span class="flag">' + c.not_found + (c.not_found === 1 ? " is" : " are") + " not backed by the source" + (c.critique ? " (in " + c.critique + " of them the citing paper is criticising the paper it cites, which that paper cannot state about itself: read those by hand)" : "") + ".</span>" : "") +
      (c.contradicted ? ' <span class="flag red">' + c.contradicted + " contradicted by the paper.</span>" : "") + sub();
  } else if (checked) {
    h.innerHTML = '<span class="big">' + checked + " of " + App.paper.citations.length + "</span> citing sentences checked so far. Check more for a fair picture." + sub();
  } else {
    h.innerHTML = '<span class="big">' + App.paper.citations.length + "</span> citing sentences. Click one, then ask the paper it cites." +
      '<span class="sub">' + (c.unavailable ? c.unavailable + (c.unavailable === 1 ? " cites a paper" : " cite papers") + " with no open text or ID. " : "") + "Checks run in your browser.</span>" + batchBar(c);
  }
  for (const li of document.querySelectorAll(".legend li")) li.hidden = !c[li.querySelector("i").className.split("s-")[1]];
  const run = App.run;
  $("#run-note").innerHTML = App.live ? (App.manuscript ? "Pasted manuscript." : "Live paper.") + " Nothing recorded: every result here comes from a check you run." :
    run ? "Recorded run: every check below ran in this page's real pipeline on " + esc(run.date) + ", model " + esc(run.model) + (run.batch ? ", " + run.batch.n + " references in " + Math.round(run.batch.ms / 1000) + " s with Check all" : "") + ". Click any sentence for the exact request, all 3 answers and the quote. Re-run any of them live." + (run.agree ? " The 3 answers agreed on " + run.agree.agree + " of " + run.agree.of + " references." : "") + " Where only an abstract was open and it did not state the claim, the mark is grey (can't check)." : "";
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
    (st === "not_found" && critiques(c.sentence) ? '<p class="muted">This sentence judges the cited paper (an error, an omission or a design choice). A paper rarely says that about itself, so orange here means "read it by hand", not "miscited".</p>' : "") +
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
  const run = App.running.get(App.key(c.n, rid));
  if (run) h += '<p class="running" role="status"><span class="spin" aria-hidden="true"></span>Asking the paper\'s agent on ' + esc(shortUrl(folder)) + ": " + run.done + " of " + run.of + " answers in…</p>";
  if (res?.noModel) {
    h += '<p class="qcheck">' + esc(res.reason) + ".</p>";
  } else if (res) {
    const where = res.basis === "abstract" ? "the paper's abstract (its full text is not open)" : r.agent.kind === "paper" ? "the paper agent's text" : "Europe PMC's text";
    if (res.votes?.length) h += '<p class="votes">' + res.votes.map((v) => '<i class="vote s-' + esc(v.label) + '" title="' + esc(LABELS[v.label]?.name || v.label) + '"></i>').join("") +
      " <b>" + res.agree + " of " + res.of + "</b> answers " + sideWord(res.label) + (res.ms ? " · " + (res.ms / 1000).toFixed(1) + " s" : "") + "</p>";
    if (res.quote) {
      h += '<blockquote class="quote">' + esc(res.quote) + "</blockquote>" +
        '<p class="qcheck' + (res.quoteOk ? " ok" : " bad") + '">' + (res.quoteOk ? "✓ Quote found word for word in " + where + "." : "✗ Quote not found in " + where + ", so this answer does not count.") + "</p>";
    } else if (res.basis === "abstract") h += '<p class="qcheck">Only the abstract is open, and it does not state this. The full paper might.</p>';
    const t = res.trust;
    if (t) {
      if (t.hash === "ok") h += '<p class="qcheck ok">✓ The agent\'s text matches the SHA-256 the open index published for it.</p>';
      else if (t.hash === "bad") h += '<p class="qcheck bad">✗ The agent\'s text does not match the SHA-256 the open index published for it: the verdict does not count.</p>';
      h += mirrorHtml(t);
      if (t.independent === "ok") h += '<p class="qcheck ok">✓ Quote also found in Europe PMC\'s own copy, fetched by this page' + (r.agent.kind === "paper" ? ", not by the agent's site" : "") + ".</p>";
      else if (t.independent === "bad") h += '<p class="qcheck bad">✗ Quote not in Europe PMC\'s own copy: the verdict does not count.</p>';
      else if (t.independent === "pending" || t.hash === "pending") h += '<p class="qcheck">Checking the quote against Europe PMC\'s own copy…</p>';
      else if (t.independent === "error") h += '<p class="qcheck">Europe PMC\'s copy could not be loaded just now; the quote was checked against ' + esc(where) + " only.</p>";
    }
    if (res.why) h += '<p class="why"><span class="k">Agent</span> ' + esc(res.why) + "</p>";
    if (res.label === "not_found" && res.reason && /does not count/.test(res.reason)) h += '<p class="muted">' + esc(res.reason.charAt(0).toUpperCase() + res.reason.slice(1)) + ".</p>";
    h += '<details><summary>Exact request and all ' + (res.votes?.length || 1) + ' answers</summary><p class="k">Sent to ' + esc(shortUrl(res.agent || r.agent.url)) + '</p><pre>' + esc(res.request || "") + "</pre>" +
      (res.votes?.length ? res.votes.map((v, i) => '<p class="k">Answer ' + (i + 1) + " · " + esc(LABELS[v.label]?.name || v.label) + (v.quote ? (v.quoteOk ? " · quote found" : " · quote not found") : "") + "</p><pre>" + esc(v.error || [v.verdict && "VERDICT: " + v.verdict, v.quote && "QUOTE: " + v.quote, v.why && "WHY: " + v.why].filter(Boolean).join("\n")) + "</pre>").join("")
        : '<p class="k">Answer</p><pre>' + esc(res.reply || "") + "</pre>") +
      (res.searches?.length ? '<p class="k">It searched its text for</p><pre>' + esc(res.searches.join("\n")) + "</pre>" : "") + "</details>" +
      '<p class="prov">' + (res.recorded ? "Recorded run · " + esc(App.run?.model || "") + " · " + esc(App.run?.date || "") : "Live run · " + esc(res.model || "") + " · just now") + "</p>";
  }
  h += '<button class="ask" data-ask data-n="' + c.n + '" data-rid="' + esc(rid) + '"' + (run ? " disabled" : "") + '>' + (run ? "Asking…" : res ? "Ask it again, live" : "Ask this paper live") + "</button></article>";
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
      if (info?.peerLabel === "cited_paper" && App.linked) info = { ...info, peerLabel: "Agent of “" + App.linked.slice(0, 70) + (App.linked.length > 70 ? "…" : "") + "”" };
      return rec ? "always" : consent ? consent(info) : "allow";
    };
    const needsKey = !e.mockLLM && !e.publisherFundedLLM && (!e.byokKey || e.byokKey === "demo");
    $("#agent-status").textContent = needsKey ? "Add your own AI provider key in ⚙ AI model settings below. It stays in this browser; checks run here, on your key." : "Ready. Click “Ask this paper live” on any citation (or “Ask the study's agent live” on a case), or type a request." + (e.publisherFundedLLM ? " This site pays for the model; add your own key in ⚙ to use yours." : "");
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
    // Europe PMC can take half a minute per paper: fetch the page's copy while the library agent fetches its own.
    const pre = sourceText(r).catch(() => null);
    const res = await checkPair(n, rid);
    const text = await pre;
    if (text === "" && res && !res.declined) {
      App.results.set(App.key(n, rid), { ...res, label: "unavailable", reason: "Europe PMC has no open text or abstract for this paper, so nothing can be checked", basis: "none", target: targetOf(r), recorded: false });
      saveLive(); renderHead(); renderStrip(); renderReader(); if (App.selected === n) renderDetail();
    }
    return !!res && !res.declined;
  }
  const res = await checkPair(n, rid);
  return !!res && !res.declined;
}

// The request for one reference of one citing sentence (same shape as the CITEINTEGRITY eval).
export function requestFor(c, r) {
  return citationRequest(c.sentence, { before: (App.prev.get(c.n) || "").replace(/⟦[^⟧]*⟧/g, ""), multi: c.refs.length > 1, paperId: r.agent.kind === "library" ? r.agent.id : "" });
}

// Page code runs the check: the cited paper's agent answers 3 times on its own site, code checks every quote and takes the majority.
export async function checkPair(n, rid) {
  const e = await bootAgent();
  const c = App.paper.citations.find((x) => x.n === +n); const r = App.paper.refs[rid];
  if (!c || !r?.agent) return null;
  const key = App.key(c.n, rid);
  if (App.running.has(key)) return null; // already being asked
  App.running.set(key, { done: 0, of: VOTES }); renderLive(c.n);
  const pid = r.pmcid || r.pmid || r.doi || r.agent.id; if (pid) europePmcCopy(pid).catch(() => {}); // fetch the independent copy while the agent answers
  App.pending = { n: c.n, rid, url: r.agent.url3 || r.agent.url, title: r.title || r.label };
  try {
    const res = await askPaper(e, { agent: r.agent, request: requestFor(c, r), label: "Agent of “" + String(r.title || r.label).slice(0, 70) + "”",
      srcText: async () => ({ text: await sourceText(r), kind: App.kinds.get(sourceKey(r)) || "" }),
      onProgress: (done, of) => { App.running.set(key, { done, of }); renderLive(c.n); } });
    if (res.declined) return res;
    res.target = targetOf(r); res.model = App.engine?.modelOverride || (App.engine?.publisherFundedLLM ? "the site's small model (gpt-6-luna)" : "your model");
    App.results.set(key, res); saveLive();
    verifyTrust(c.n, rid);
    return res;
  } finally { App.running.delete(key); renderHead(); renderStrip(); renderReader(); if (App.selected === c.n) renderDetail(); }
}

// After the verdict: the trust checks (hash pin, Europe PMC's own copy). A quote missing from Europe PMC's copy does not count.
async function verifyTrust(n, rid) {
  const key = App.key(n, rid); const res = App.results.get(key); const r = App.paper.refs[rid];
  if (!res || !r?.agent) return;
  const token = {}; res.trustToken = token;
  res.trust = { hash: "pending", independent: res.quote ? "pending" : "none" }; if (App.selected === n) renderDetail();
  let t;
  try { t = await trustChecks(r.agent, res.quote, r.pmcid || r.pmid || r.doi || r.agent.id); } catch { t = { hash: "error", independent: "error" }; }
  // The result may have been copied since (saved, re-rendered): update whichever copy holds this run.
  const cur = App.results.get(key); if (!cur || (cur !== res && cur.trustToken !== token)) return;
  cur.trust = t;
  if ((t.independent === "bad" || t.hash === "bad") && cur.label !== "not_found" && cur.label !== "unavailable") {
    cur.label = "not_found"; cur.reason = t.hash === "bad" ? "the paper agent's text does not match the hash published for it, so its verdict does not count" : "the quote is not in Europe PMC's own copy of the paper, so the verdict does not count";
  }
  saveLive(); renderHead(); renderStrip(); renderReader(); if (App.selected === n) renderDetail();
}

function renderLive(n) { if (App.selected === n) renderDetail(); renderHead(); }

// Check every unchecked reference on the page, one after another. "Always allow" on the first consent card covers the rest.
function batchBar(c) {
  if (App.batch) return '<span class="batch">Checking ' + App.batch.at + " of " + App.batch.total + ", " + POOL + " at a time… <button type=\"button\" data-batch>Stop</button></span>";
  const todo = openPairs().length;
  return todo ? '<span class="batch"><button type="button" data-batch>Check all ' + todo + " unchecked references</button> " + POOL + " at a time, 3 answers each." + (App.lastBatch ? " Last run: " + App.lastBatch.n + " references in " + Math.round(App.lastBatch.ms / 1000) + " s." : "") + "</span>" : (App.lastBatch ? '<span class="batch">Checked ' + App.lastBatch.n + " references in " + Math.round(App.lastBatch.ms / 1000) + " s, " + POOL + " at a time.</span>" : "");
}
function openPairs() {
  return App.paper.citations.flatMap((c) => c.refs.filter((r) => App.paper.refs[r]?.agent && !App.results.has(App.key(c.n, r))).map((r) => [c.n, r]));
}
const POOL = 4;
async function checkAll() {
  const todo = openPairs();
  if (!todo.length) return;
  App.batch = { at: 0, total: todo.length, stop: false, t0: performance.now(), done: 0 };
  renderHead();
  let i = 0, stopped = false;
  const worker = async () => {
    while (i < todo.length && !App.batch.stop && !stopped) {
      const [n, rid] = todo[i++]; App.batch.at = Math.min(i, todo.length); renderHead();
      if (!(await runOne(n, rid))) { stopped = true; break; }
      App.batch.done++;
    }
  };
  try {
    await runOne(...todo[i++]).then((ok) => { if (!ok) stopped = true; else App.batch.done++; }); // the first one alone, so one consent card covers the rest
    await Promise.all(Array.from({ length: POOL }, worker));
    if (!App.batch.stop && !stopped) App.lastBatch = { n: App.batch.done, ms: performance.now() - App.batch.t0 };
  } finally { App.batch = null; renderHead(); }
}

// ---------- actions the checker agent calls (see checker-actions.js) ----------
function findRef(c, ref) {
  const want = String(ref ?? "").trim().replace(/^\[|\]$/g, "");
  if (!want) return c.refs.length === 1 ? c.refs[0] : null;
  return c.refs.find((rid) => rid === want || App.paper.refs[rid]?.label === want) || null;
}

// The checker agent's own peer call: bind its cited_paper link slot to one reference's agent, so it can ask that agent itself.
export async function linkPaper({ citation, reference }) {
  if (!App.paper) return { ok: false, reason: "No paper is open on the page yet." };
  const c = App.paper.citations.find((x) => x.n === +citation);
  if (!c) return { ok: false, reason: "There is no citation " + citation + ". This paper has citations 1 to " + App.paper.citations.length + "." };
  const rid = findRef(c, reference);
  if (!rid) return { ok: false, reason: "Citation " + c.n + " cites " + c.refs.length + " references (" + c.refs.map((x) => App.paper.refs[x].label || x).join(", ") + "). Say which one." };
  const r = App.paper.refs[rid];
  if (!r.agent) return { ok: false, reason: "Reference " + (r.label || rid) + " has no PMCID, PMID or DOI, so no agent can be found for it." };
  const url = r.agent.url3 || r.agent.url;
  const e = App.engine || await bootAgent();
  e.top.network.setLink("cited_paper", url);
  App.linked = String(r.title || r.label || rid);
  e.runtimeAllowedPeers?.add(new URL(url).origin);
  select(c.n, { scroll: false });
  return { ok: true, citation: c.n, reference: r.label || rid, paper: r.title, first_author: r.firstAuthor || "", year: r.year || "", agent: shortUrl(url),
    agent_kind: r.agent.kind === "paper" ? "the paper's own agent" : "the open-access library agent (reads Europe PMC)",
    note: r.agent.kind === "library" ? "Start your question with: Paper " + r.agent.id + "." : "" };
}

// The checker agent's check: page code asks the paper's agent 3 times and sets the label (see checkPair).
export async function checkCitation({ citation, reference }) {
  if (!App.paper) return { ok: false, reason: "No paper is open on the page yet." };
  // At most 4 checks per request from the chat (code, not only the prompt): more is what "Check all" is for.
  const now = Date.now(); App.agentChecks = (App.agentChecks || []).filter((t) => now - t < 120000);
  if (App.agentChecks.length >= 4) return { ok: false, reason: "Four citations were just checked from the chat. For more, the visitor can press \"Check all\" under the headline." };
  App.agentChecks.push(now);
  const c = App.paper.citations.find((x) => x.n === +citation);
  if (!c) return { ok: false, reason: "There is no citation " + citation + ". This paper has citations 1 to " + App.paper.citations.length + "." };
  const rid = findRef(c, reference);
  if (!rid) return { ok: false, reason: "Citation " + c.n + " cites " + c.refs.length + " references (" + c.refs.map((x) => App.paper.refs[x].label || x).join(", ") + "). Say which one to check." };
  const r = App.paper.refs[rid];
  if (!r.agent) return { ok: false, reason: "Reference " + (r.label || rid) + " has no PMCID, PMID or DOI, so no agent can be found for it." };
  select(c.n, { scroll: false });
  const res = await checkPair(c.n, rid);
  if (!res) return { ok: false, reason: "The check could not run." };
  if (res.declined) return { ok: false, reason: "The visitor declined to contact that paper's agent, so it was not asked." };
  return { ok: true, citation: c.n, reference: r.label || rid, paper: r.title, label: LABELS[res.label].name, reason: res.reason, answers_agreeing: res.agree + " of " + res.of, quote: res.quoteOk ? res.quote : "", agent: shortUrl(res.agent) };
}

export function listCitations() {
  const out = App.paper.citations.map((c) => ({ citation: c.n, section: c.section, status: LABELS[sentenceStatus(c)].name, references: c.refs.map((r) => { const x = App.paper.refs[r]; return (x.label || r) + (x.firstAuthor || x.year ? " (" + [x.firstAuthor, x.year].filter(Boolean).join(" ") + ")" : ""); }).join(", "), sentence: c.sentence.slice(0, 160) }));
  const m = App.paper.meta || {};
  const abs = m.abstract || ((App.paper.sections || []).find((s) => /abstract/i.test(s.name))?.sentences || []).join(" ");
  return { paper: m.title, authors: (m.authors || []).slice(0, 3).join(", ") + ((m.authors || []).length > 3 ? " et al." : ""), year: m.year || "", abstract: String(abs || "").slice(0, 1500), counts: counts(), citations: out.slice(0, 120) };
}

// ---------- the measurement (numbers.json: eval/ci/score.mjs and eval/score.mjs) ----------
const COND = {
  title: "Claim and the cited paper's title only",
  full: "Whole abstract in one prompt (strongest baseline)",
  agent: "Ask the paper's agent, then check the quote (this site)",
};
const CI_COND = [
  ["agent3v3", "This site: the paper's own agent, 3 answers, majority"],
  ["agent3v1", "One answer from the paper's own agent"],
  ["full2", "Same model, whole paper in one prompt, one answer (baseline)"],
];
async function renderProof() {
  let n;
  try { n = await getJson("data/numbers.json"); } catch { $("#proof-lead").textContent = "The measurement could not be loaded."; return; }
  const pct = (x) => (Math.round(x * 1000) / 10).toLocaleString("en", { minimumFractionDigits: 1 }) + "%";
  const ci = (v) => pct(v[0]) + "–" + pct(v[1]);
  const f2 = (x) => x.toFixed(2);
  const k = n.citeintegrity;
  if (k) {
    const a = k.conditions.agent3v3, d = k.f1_differences["agent3v3-full2"];
    const sc = $("#score"); if (sc) sc.innerHTML = "Across all " + k.n + " expert-labelled citations in the test set, the check caught <b>" + a.tp + " of " + (a.tp + a.fn) + "</b> that their source does not back (" + pct(a.recall) + ") and raised a false alarm on " + pct(a.false_alarm) + " of correct ones. It matches one well-prompted model call on accuracy, and adds what one prompt can't: the study's own words behind every verdict, checked word for word. <a href=\"#proof\">How it was measured</a>";
    $("#proof-lead").innerHTML = "On the CITEINTEGRITY test set, the check flagged <b>" + a.tp + " of the " + (a.tp + a.fn) + "</b> citations whose source does not back them (" + pct(a.recall) + "), and raised a false alarm on " + a.fp + " of " + (a.fp + a.tn) + " correct ones (" + pct(a.false_alarm) + ").";
    const lab = { IRRELEVANT: "Irrelevant source", NOT_SUBSTANTIATE: "Not substantiated", CONTRADICT: "Contradicts" };
    $("#proof-chart").innerHTML = '<table class="ptable"><thead><tr><th>Check</th><th>Catches source does not back</th><th>False alarm on correct</th><th>F1 (95% CI)</th></tr></thead><tbody>' +
      CI_COND.filter(([c]) => k.conditions[c]).map(([c, name]) => { const x = k.conditions[c]; return "<tr" + (c === "agent3v3" ? ' class="us"' : "") + "><td>" + esc(name) + "</td><td>" + pct(x.recall) + "</td><td>" + pct(x.false_alarm) + "</td><td>" + f2(x.f1) + " (" + f2(x.f1_ci95[0]) + "–" + f2(x.f1_ci95[1]) + ")</td></tr>"; }).join("") + "</tbody></table>" +
      '<p class="fine"><b>Same accuracy as one prompt, plus a source you can check:</b> the agent design scores ' + (d.mean >= 0 ? "+" : "") + f2(d.mean) + " F1 above the same model reading the whole paper in one prompt, but the 95% interval (" + f2(d.ci95[0]) + " to " + f2(d.ci95[1]) + ") includes zero. What the agents add is how each answer arrives: from the paper's own site, with a quote that code finds word for word, three times, then checked against Europe PMC's own copy.</p>" +
      '<ul class="facts"><li>Caught by kind: ' + Object.entries(lab).map(([g, t]) => t.toLowerCase() + " " + a.flagged_by_label[g]).join(", ") + ".</li>" +
      "<li>The 3 answers agree on backed or not backed for " + a.votes_agree.agree + " of " + a.votes_agree.of + " citations (" + pct(a.votes_agree.rate) + ").</li>" +
      "<li>Minor errors (oversimplifies, misquotes, etiquette) are not what it is built for: it flagged " + a.minor_flagged + " of " + a.minor + ".</li>" +
      "<li>" + a.refused + " of " + k.n + " was refused by the model provider's biology filter; it counts as a miss.</li></ul>";
    $("#proof-fine").innerHTML = esc(k.test_set) + ". Labels by the dataset's annotators, not by us. Primary metric and method fixed in writing before the single test run (" +
      '<a href="https://github.com/ToukoUrsin/ask-the-source/blob/main/eval/ci/PREREGISTER.md">PREREGISTER.md</a>), tuned only on the dev split. Model gpt-6-luna. The dataset paper\'s own baselines group minor errors with major ones, so they are not comparable (GPT-4 in-context F1 0.09 on its "not accurate" class, fine-tuned MultiVerS 0.43). ' +
      'Script and raw answers: <a href="https://github.com/ToukoUrsin/ask-the-source/tree/main/eval/ci">eval/ci/</a>.';
  }
  const c = n.conditions;
  if (c) {
    const bars = (metric, title, note) => "<h3>" + esc(title) + '</h3><div class="bars">' + Object.keys(COND).filter((key) => c[key]).map((key) =>
      "<span>" + esc(COND[key]) + '</span><span class="track"><span class="bar' + (key === "agent" ? " us" : "") + '" style="width:' + Math.max(0.6, c[key][metric] * 100) + '%"></span></span><span class="v">' + pct(c[key][metric]) + "</span>").join("") + "</div>" +
      (note ? '<p class="fine">' + note + "</p>" : "");
    const el = document.createElement("details"); el.className = "earlier";
    el.innerHTML = "<summary>Earlier measurement: SciFact claims (v1 agent, " + esc(String(c.agent.n)) + " claim–abstract pairs)</summary>" +
      bars("false_support_rate", "Says “supported” when the paper does not support it", "Lower is better. 95% intervals: " + Object.keys(COND).map((key) => esc(COND[key].split(" (")[0].toLowerCase()) + " " + ci(c[key].false_support_ci95)).join("; ") + ".") +
      bars("accuracy", "Gives the expert's label", "The v1 agent did not beat reading the whole abstract on accuracy; the intervals overlap.") +
      '<p class="fine">' + esc(n.dataset) + ". Code version " + esc(n.code_version) + ".</p>";
    $("#proof").append(el);
  }
}

// ---------- real CITEINTEGRITY cases (first screen) ----------
const GOLD = { CONTRADICT: "Contradicts its source", NOT_SUBSTANTIATE: "Not substantiated by its source", IRRELEVANT: "Irrelevant to its source", ACCURATE: "Accurate",
  OVERSIMPLIFY: "Oversimplifies", MISQUOTE: "Misquotes", ETIQUETTE: "Citation etiquette", INDIRECT: "Indirect", INDIRECT_NOT_REVIEW: "Indirect" };
const MAJOR = new Set(["CONTRADICT", "NOT_SUBSTANTIATE", "IRRELEVANT"]);
let agentIndexP = null;
const agentIndex = () => (agentIndexP ||= getJson(AGENTS_INDEX).catch((e) => { agentIndexP = null; throw e; }));
const claimHtml = (s) => esc(s).replace(/\[this paper\]/g, '<mark class="tp">[this paper]</mark>').replace(/\[other work\]/g, '<span class="ow">[other work]</span>');
const votesOf = (res) => (res.votes || []).map((v) => (typeof v === "string" ? v : v.label));
const flagged = (l) => l === "not_found" || l === "contradicted";

function caseCard(cs, { big = false } = {}) {
  const live = App.caseLive.get(cs.key); const run = App.caseRun.get(cs.key);
  const res = live || cs.recorded;
  const vs = votesOf(res);
  const agree = res.agree ?? vs.filter((l) => flagged(l) === flagged(res.label)).length;
  const right = flagged(res.label) === MAJOR.has(cs.gold);
  const c = cs.citing, d = cs.cited;
  const t = live?.trust;
  return '<article class="case' + (big ? " big" : "") + '">' +
    '<p class="k">' + esc([c.year, c.journal].filter(Boolean).join(" · ")) + ' · <a href="https://europepmc.org/article/PMC/' + esc(c.pmcid) + '">' + esc(c.pmcid) + "</a></p>" +
    '<p class="citing-title">' + esc(c.title) + "</p>" +
    '<blockquote class="claim">' + claimHtml(cs.claim) + "</blockquote>" +
    '<p class="gold"><span class="k">Expert label</span> <b>' + esc(GOLD[cs.gold] || cs.gold) + "</b></p>" +
    '<div class="answer">' +
    '<p class="k">[this paper] = ' + '<a href="https://europepmc.org/article/PMC/' + esc(d.pmcid) + '">' + esc(d.title) + "</a>" + (d.year ? " (" + esc(d.year) + ")" : "") + "</p>" +
    '<p class="verdict"><span class="chip s-' + esc(res.label) + '">' + esc(LABELS[res.label]?.name || res.label) + '</span> <span class="votes">' + vs.map((l) => '<i class="vote s-' + esc(l) + '" title="' + esc(LABELS[l]?.name || l) + '"></i>').join("") + " " + agree + " of " + (vs.length || 1) + " answers " + sideWord(res.label) + (() => {
      // Sampled answers on the same side can differ in strength ("contradicted" vs "not backed"): show the split.
      const side = vs.filter((l) => flagged(l) === flagged(res.label)); const kinds = [...new Set(side)];
      return kinds.length > 1 ? " (" + kinds.map((l) => side.filter((x) => x === l).length + " " + (LABELS[l]?.name || l).toLowerCase()).join(", ") + ")" : "";
    })() + "</span></p>" +
    (res.quote ? '<blockquote class="quote">' + esc(res.quote) + "</blockquote>" : "") +
    (res.why ? '<p class="why"><span class="k">Agent</span> ' + esc(res.why) + "</p>" : "") +
    (t ? (t.hash === "ok" ? '<p class="qcheck ok">✓ Agent\'s text matches its published SHA-256.</p>' : t.hash === "bad" ? '<p class="qcheck bad">✗ Agent\'s text does not match its published SHA-256.</p>' : "") + mirrorHtml(t) +
      (t.independent === "ok" ? '<p class="qcheck ok">✓ Quote found word for word in Europe PMC\'s own copy, fetched by this page.</p>' : t.independent === "bad" ? '<p class="qcheck bad">✗ Quote not in Europe PMC\'s own copy' + (flagged(res.label) ? ", so it is not confirmed." : ": the verdict does not count.") + "</p>" : t.independent === "error" ? '<p class="qcheck">Europe PMC\'s full text did not load just now; the quote was checked against the agent\'s text only.</p>' : "") : "") +
    "</div>" +
    '<p class="prov">' + (live ? "Live just now · " + esc(shortUrl(live.agent)) + " · " + (live.ms / 1000).toFixed(1) + " s" : "Recorded in the pre-registered test run") + " · " + (right ? '<span class="right">matches the experts: both say ' + (flagged(res.label) ? "not backed" : "backed") + "</span>" : '<span class="wrong">' + (MAJOR.has(cs.gold) ? "missed" : "false alarm") + "</span>") + "</p>" +
    (run ? '<p class="running" role="status"><span class="spin" aria-hidden="true"></span>Asking the study\'s agent: ' + run.done + " of " + run.of + " answers in…</p>" : "") +
    (run?.error ? '<p class="qcheck bad">' + esc(run.error) + "</p>" : "") +
    '<button class="ask" data-case="' + esc(cs.key) + '"' + (run && !run.error ? " disabled" : "") + ">" + (run && !run.error ? "Asking…" : live ? "Ask it again, live" : "Ask the study's agent live") + "</button>" +
    "</article>";
}

function renderCases() {
  if (!App.cases) return;
  const by = (g) => App.cases.filter((c) => c.group === g);
  $("#pair").innerHTML = by("pair").map((c) => caseCard(c, { big: true })).join("");
  $("#wall-caught").innerHTML = by("caught").map((c) => caseCard(c)).join("");
  $("#wall-wrong").innerHTML = by("missed").concat(by("false_alarm")).map((c) => caseCard(c)).join("");
}

async function askCase(key) {
  const cs = App.cases?.find((c) => c.key === key); if (!cs || (App.caseRun.get(key) && !App.caseRun.get(key).error)) return;
  if (Date.now() - (App.lastCaseAsk || 0) < 4000) return; // one run per click, even on a double click
  App.lastCaseAsk = Date.now();
  App.caseRun.set(key, { done: 0, of: VOTES }); renderCases();
  try {
    const e = await openAgent();
    const needsKey = !e.mockLLM && !e.publisherFundedLLM && (!e.byokKey || e.byokKey === "demo");
    if (needsKey) throw new Error("Add your own AI provider key in ⚙ AI model settings, then press the button again.");
    const agent = agentFor({ pmcid: cs.cited.pmcid, pmid: cs.cited.pmid, doi: cs.cited.doi }, await agentIndex());
    if (!agent) throw new Error("No agent for this paper.");
    const srcText = agent.kind === "paper"
      ? async () => { const t = await agentText(agent.text); return { text: plain(t.paper), kind: t.paper.textKind || "full" }; }
      : async () => { const p = await europePmcCopy(agent.id); return { text: p && p.textKind !== "none" ? plain(p) : "", kind: p?.textKind || "" }; };
    europePmcCopy(cs.cited.pmcid).catch(() => {}); // start the independent copy now, so the trust check is ready with the answers
    const res = await askPaper(e, { agent, request: citationRequest(cs.claim, { before: cs.before, multi: cs.multi, paperId: agent.kind === "library" ? agent.id : "" }),
      label: "Agent of “" + cs.cited.title.slice(0, 70) + "”", srcText, onProgress: (done, of) => { App.caseRun.set(key, { done, of }); renderCases(); } });
    if (res.declined) { App.caseRun.delete(key); renderCases(); return; }
    if (res.votes?.length && res.votes.every((v) => v.error)) throw new Error("The model did not answer just now (" + String(res.votes[0].error).slice(0, 120) + "). Press the button to try again.");
    res.trust = await trustChecks(agent, res.quote, cs.cited.pmcid);
    if ((res.trust.independent === "bad" || res.trust.hash === "bad") && !flagged(res.label)) { res.label = "not_found"; res.reason = "the quote did not pass the independent check"; }
    App.caseLive.set(key, res); App.caseRun.delete(key);
    try { localStorage.setItem("ats:cases:v1", JSON.stringify([...App.caseLive])); } catch { /* storage full or blocked */ }
  } catch (err) { App.caseRun.set(key, { done: 0, of: VOTES, error: err.message }); }
  renderCases();
}

async function loadCases() {
  // Live re-runs of the cases survive a reload (this browser only).
  try { for (const [k, v] of JSON.parse(localStorage.getItem("ats:cases:v1") || "[]")) App.caseLive.set(k, v); } catch { /* none */ }
  try { const d = await getJson("data/cases.json"); App.cases = d.cases; App.caseInfo = d; renderCases(); }
  catch { $("#pair").innerHTML = '<p class="muted">The cases could not be loaded.</p>'; }
}

// ---------- start ----------
function wire() {
  document.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-ask], [data-batch], [data-case], .cite, .cell, .close, [data-open-agent], [data-close-agent]");
    if (!t) return;
    // One run per click: a double click must not start two runs (two consent cards, twice the model calls).
    if (t.matches("[data-ask], [data-case]")) { if (t.disabled) return; t.disabled = true; }
    if (t.matches("[data-case]")) return askCase(t.dataset.case);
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
  $("#ms-form")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const v = $("#ms-text").value;
    if (!v.trim()) { $("#ms-error").textContent = "Paste the manuscript text first: the body with numbered citations, then the numbered reference list."; $("#ms-error").hidden = false; $("#ms-text").focus(); return; }
    try { manuscriptXml(v); } catch (err) { $("#ms-error").textContent = err.message; $("#ms-error").hidden = false; return; }
    try { sessionStorage.setItem("ats:manuscript", v); } catch { /* storage blocked */ }
    location.search = "?manuscript=pasted";
  });
  $("#ms-example")?.addEventListener("click", () => { location.search = "?manuscript=example"; });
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
  const ms = !id && new URLSearchParams(location.search).get("manuscript");
  if (ms) {
    $("#cases").hidden = true;
    $("#paper p").textContent = "A manuscript you pasted. Its text stays in this browser: only a citing sentence is sent, after you agree, to the agent of the paper it cites.";
    $("#paper-kind").textContent = "Reading the manuscript…";
    try {
      await loadManuscript(ms);
      $("#paper p").textContent += " References were found in Europe PMC by DOI, PMID or title (" + App.msFound.found + " of " + App.msFound.of + " found): check the matches in each card.";
      status(""); renderAll(); document.body.classList.add("ready"); renderProof();
    } catch (err) {
      status(err.message);
      $("#paper-title").textContent = "Couldn't read that manuscript";
      $("#paper-kind").innerHTML = '<a href="./#paper">Go back and paste it again</a>';
      document.body.classList.add("ready", "failed");
    }
    return;
  }
  if (id) { $("#cases").hidden = true; $("#paper p").textContent = "Opened live from Europe PMC. Each citing sentence is sent to the agent of the paper it cites."; } else loadCases();
  if (id) $("#paper-kind").textContent = "Opening a paper from Europe PMC…";
  try {
    if (id) await loadLive(id); else await loadPrepared();
    if (App.byTitle) $("#paper p").textContent += " Found by title search (best match): check it is the paper you meant.";
    status("");
    renderAll();
    document.body.classList.add("ready");
    renderProof();
    if (App.live && !App.manuscript && App.index) fillMissing();
  } catch (err) {
    const net = err.name === "TypeError" || err.name === "TimeoutError" || /failed to fetch|network|timed? ?out/i.test(err.message);
    status(net ? "Europe PMC did not answer just now (it is slow or unreachable). Open the paper again in a minute." : /slow right now/.test(err.message) ? err.message : err.message + " Try another PMCID, PMID, DOI or title.");
    $("#paper-title").textContent = "Couldn't open that paper";
    $("#paper-kind").innerHTML = '<a href="./">Go back to the example review</a>';
    document.body.classList.add("ready", "failed");
  }
}
start();
