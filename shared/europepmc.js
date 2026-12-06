// Europe PMC: find a paper by PMCID, PMID or DOI and read its open text. Works in browsers (CORS *) and Node.
import { paperText, sentences, decode } from "./jats.js";

const API = "https://www.ebi.ac.uk/europepmc/webservices/rest/";

const titleQuery = (w) => "TITLE:(" + w.map((x) => '"' + x + '"').join(" AND ") + ") AND (SRC:MED OR SRC:PMC)";

/** Turn what a person pastes (a PMCID, PMID, DOI or a link with one) into a search query. */
export function queryFor(input) {
  const s = String(input || "").trim();
  let m;
  if ((m = s.match(/\bPMC\s*[:#-]?\s*(\d{4,9})\b/i))) return { kind: "pmcid", id: "PMC" + m[1], q: "PMCID:PMC" + m[1] };
  if ((m = s.match(/\b10\.\d{4,9}\/[^\s"<>]+/))) { const doi = m[0].replace(/[.)\],;]+$/, ""); return { kind: "doi", id: doi, q: 'DOI:"' + doi + '"' }; }
  if ((m = s.match(/(?:pubmed[^0-9]*)?\b(\d{6,9})\b/i))) return { kind: "pmid", id: m[1], q: "EXT_ID:" + m[1] + " AND SRC:MED" };
  // Three or more words and no id: read it as a title, and search Europe PMC for it (best match first).
  const words = s.replace(/["“”]/g, " ").replace(/[^\p{L}\p{N}\s-]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 3 && s.length <= 300) return { kind: "title", id: s, words: words.slice(0, 30), q: titleQuery(words.slice(0, 30)) };
  return null;
}

// Europe PMC often answers 500/502/503 for a moment: try again twice before giving up.
// Each try gives up after 60 s, so a request Europe PMC never answers cannot hang the page.
async function fetchRetry(url, signal) {
  for (let t = 0; ; t++) {
    const limit = AbortSignal.timeout(60000);
    let r;
    try { r = await fetch(url, { signal: signal ? AbortSignal.any([signal, limit]) : limit }); }
    catch (e) { if (signal?.aborted || t >= 2) throw e; continue; }
    if (r.ok || r.status < 500 || t >= 2) return r;
    await new Promise((ok) => setTimeout(ok, 800 * (t + 1)));
  }
}

async function getJson(url, signal) {
  const r = await fetchRetry(url, signal);
  if (!r.ok) throw new Error("Europe PMC answered " + r.status);
  return r.json();
}

/** Look one paper up. Returns null when Europe PMC does not know it. */
export async function lookup(input, { signal } = {}) {
  const q = queryFor(input);
  if (!q) return null;
  // For a title, look at the first 5 matches and take the most cited one that is not a correction notice.
  const find = async (query) => {
    const list = (await getJson(API + "search?format=json&resultType=core&pageSize=" + (q.kind === "title" ? 5 : 1) + "&query=" + encodeURIComponent(query), signal)).resultList?.result || [];
    const ok = list.filter((x) => !/^(correction|erratum|retraction|corrigendum)\b/i.test(String(x.title || "")));
    return (ok.length ? ok : list).sort((a, b) => (+b.citedByCount || 0) - (+a.citedByCount || 0))[0];
  };
  let r = await find(q.q);
  // A typed title often ends or starts with an author name: then try it without the last word, then without the first.
  if (!r && q.kind === "title" && q.words.length >= 4) r = (await find(titleQuery(q.words.slice(0, -1)))) || (await find(titleQuery(q.words.slice(1))));
  if (!r) return null;
  return {
    pmcid: r.pmcid || "", pmid: r.pmid || "", doi: r.doi || "",
    title: decode(String(r.title || "").replace(/<[^>]+>/g, "")).replace(/\.$/, ""),
    authors: r.authorString || "", journal: r.journalInfo?.journal?.title || r.bookOrReportDetails?.publisher || "",
    year: r.pubYear || "", license: r.license || "", source: r.source || "", matchedBy: q.kind, openAccess: r.isOpenAccess === "Y" && !!r.pmcid,
    abstract: decode(String(r.abstractText || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(),
  };
}

// The same JATS full text from NCBI PMC, used when Europe PMC is slow or down.
const NCBI = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&retmode=xml&id=";

export async function fullTextXML(pmcid, { signal } = {}) {
  let status = 0;
  try {
    const t = AbortSignal.timeout(25000); // Europe PMC's full text can take 15 s or more on a busy day
    const r = await fetch(API + pmcid + "/fullTextXML", { signal: signal ? AbortSignal.any([signal, t]) : t });
    if (r.ok) return r.text();
    status = r.status;
  } catch (e) { if (signal?.aborted) throw e; }
  const r = await fetchRetry(NCBI + String(pmcid).replace(/^PMC/i, ""), signal);
  const xml = r.ok ? await r.text() : "";
  if (/<body>/.test(xml)) return xml;
  throw new Error("No open full text for " + pmcid + " (Europe PMC " + (status || "timeout") + ", NCBI " + r.status + ")");
}

/** Europe PMC's own matched reference list for a paper, by PMID: [{order, pmid, title, year}]. */
export async function referenceIds(pmid, { signal } = {}) {
  if (!pmid) return [];
  const j = await getJson(API + "MED/" + pmid + "/references?format=json&pageSize=1000", signal);
  return (j.referenceList?.reference || []).map((r) => ({ order: +r.citedOrder || 0, pmid: r.source === "MED" ? String(r.id || "") : "", title: String(r.title || ""), year: String(r.pubYear || "") }));
}

export function sourceUrl(p) {
  return p.pmcid ? "https://europepmc.org/article/PMC/" + p.pmcid : p.pmid ? "https://europepmc.org/article/MED/" + p.pmid : p.doi ? "https://doi.org/" + p.doi : "";
}

/**
 * The text a paper agent answers from: the open-access full text when there is one,
 * otherwise the abstract. textKind says which.
 */
export async function readPaper(input, { signal } = {}) {
  const info = await lookup(input, { signal });
  if (!info) return null;
  if (info.openAccess) {
    try {
      const xml = await fullTextXML(info.pmcid, { signal });
      const t = paperText(xml);
      if (t.sections.some((s) => s.sentences.length)) {
        return { ...t, title: t.title || info.title, ids: { pmcid: info.pmcid, pmid: info.pmid || t.ids.pmid, doi: info.doi || t.ids.doi },
          authors: t.authors.length ? t.authors : [info.authors], license: t.license || info.license, textKind: "full", source: sourceUrl(info) };
      }
    } catch (e) { if (signal?.aborted) throw e; }
  }
  return { title: info.title, authors: [info.authors], journal: info.journal, year: info.year, ids: { pmcid: info.pmcid, pmid: info.pmid, doi: info.doi },
    license: info.license, textKind: info.abstract ? "abstract" : "none", source: sourceUrl(info),
    sections: info.abstract ? [{ name: "Abstract", sentences: sentences(info.abstract) }] : [] };
}
