// Europe PMC: find a paper by PMCID, PMID or DOI and read its open text. Works in browsers (CORS *) and Node.
import { paperText, sentences, decode } from "./jats.js";

const API = "https://www.ebi.ac.uk/europepmc/webservices/rest/";

/** Turn what a person pastes (a PMCID, PMID, DOI or a link with one) into a search query. */
export function queryFor(input) {
  const s = String(input || "").trim();
  let m;
  if ((m = s.match(/\bPMC\d{4,9}\b/i))) return { kind: "pmcid", id: m[0].toUpperCase(), q: "PMCID:" + m[0].toUpperCase() };
  if ((m = s.match(/\b10\.\d{4,9}\/[^\s"<>]+/))) { const doi = m[0].replace(/[.)\],;]+$/, ""); return { kind: "doi", id: doi, q: 'DOI:"' + doi + '"' }; }
  if ((m = s.match(/(?:pubmed[^0-9]*)?\b(\d{6,9})\b/i))) return { kind: "pmid", id: m[1], q: "EXT_ID:" + m[1] + " AND SRC:MED" };
  return null;
}

// Europe PMC often answers 500/502/503 for a moment: try again twice before giving up.
async function fetchRetry(url, signal) {
  for (let t = 0; ; t++) {
    const r = await fetch(url, { signal });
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
  const j = await getJson(API + "search?format=json&resultType=core&pageSize=1&query=" + encodeURIComponent(q.q), signal);
  const r = j.resultList?.result?.[0];
  if (!r) return null;
  return {
    pmcid: r.pmcid || "", pmid: r.pmid || "", doi: r.doi || "",
    title: decode(String(r.title || "").replace(/<[^>]+>/g, "")).replace(/\.$/, ""),
    authors: r.authorString || "", journal: r.journalInfo?.journal?.title || r.bookOrReportDetails?.publisher || "",
    year: r.pubYear || "", license: r.license || "", openAccess: r.isOpenAccess === "Y" && !!r.pmcid,
    abstract: decode(String(r.abstractText || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim(),
  };
}

export async function fullTextXML(pmcid, { signal } = {}) {
  const r = await fetchRetry(API + pmcid + "/fullTextXML", signal);
  if (!r.ok) throw new Error("No open full text for " + pmcid + " (Europe PMC " + r.status + ")");
  return r.text();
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
