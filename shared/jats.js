// Read a JATS XML article (the format PubMed Central and Europe PMC publish) into plain sections,
// sentences and citations. String-based, no DOM, so it runs in the browser, in Node and in a GitHub Action.

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decode(s) {
  return String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
const strip = (s) => decode(String(s || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

function first(xml, re) { const m = xml.match(re); return m ? m[1] : ""; }

const ABBR = /(?:\bet al|\be\.g|\bi\.e|\bFig|\bFigs|\bvs|\bca|\bapprox|\bRef|\bNo|\bvol|\bSt|\bDr|\bcf|\bresp)\.$/i;
/** Split a paragraph into sentences, keeping abbreviations like "et al." inside. */
export function sentences(text) {
  const parts = String(text || "").split(/(?<=[.!?])\s+(?=[A-Z0-9(\[⟦])/);
  const out = [];
  for (const p of parts) {
    if (out.length && (ABBR.test(out[out.length - 1]) || /\b[A-Z]\.$/.test(out[out.length - 1]))) out[out.length - 1] += " " + p;
    else out.push(p);
  }
  return out.map((s) => s.trim()).filter((s) => s.length > 1);
}

/** Article metadata: title, authors, journal, year, ids, licence. */
export function meta(xml) {
  const front = first(xml, /<front>([\s\S]*?)<\/front>/) || xml;
  const ids = {};
  for (const m of front.matchAll(/<article-id[^>]*pub-id-type="([^"]+)"[^>]*>([^<]+)<\/article-id>/g)) ids[m[1]] = m[2].trim();
  const authors = [...front.matchAll(/<contrib[^>]*contrib-type="author"[^>]*>([\s\S]*?)<\/contrib>/g)].map((m) => {
    const sur = strip(first(m[1], /<surname>([\s\S]*?)<\/surname>/)); const given = strip(first(m[1], /<given-names[^>]*>([\s\S]*?)<\/given-names>/));
    return [given, sur].filter(Boolean).join(" ");
  }).filter(Boolean);
  const lic = first(front, /<license[^>]*xlink:href="([^"]+)"/) || first(front, /<ali:license_ref[^>]*>([^<]+)</) || "";
  return {
    title: strip(first(front, /<article-title[^>]*>([\s\S]*?)<\/article-title>/)),
    authors,
    journal: strip(first(front, /<journal-title[^>]*>([\s\S]*?)<\/journal-title>/)),
    year: strip(first(front, /<pub-date[^>]*>[\s\S]*?<year>(\d{4})<\/year>/)),
    ids: { pmcid: ids.pmcid ? (ids.pmcid.startsWith("PMC") ? ids.pmcid : "PMC" + ids.pmcid) : (ids.pmc ? "PMC" + ids.pmc.replace(/^PMC/, "") : ""), pmid: ids.pmid || "", doi: ids.doi || "" },
    license: lic.trim(),
    abstract: strip(first(front, /<abstract(?:\s[^>]*)?>([\s\S]*?)<\/abstract>/)).slice(0, 2000),
  };
}

/** The reference list: id -> {label, title, authors, year, pmid, doi, pmcid, text}. */
export function references(xml) {
  const refs = {}; let order = 0;
  for (const m of xml.matchAll(/<ref\s[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/ref>/g)) {
    const body = m[2]; const r = { id: m[1], order: ++order };
    for (const p of body.matchAll(/<pub-id[^>]*pub-id-type="([^"]+)"[^>]*>([^<]+)<\/pub-id>/g)) r[p[1] === "pmc" ? "pmcid" : p[1]] = p[2].trim();
    r.label = strip(first(body, /<label>([\s\S]*?)<\/label>/));
    r.title = strip(first(body, /<article-title[^>]*>([\s\S]*?)<\/article-title>/));
    r.year = strip(first(body, /<year[^>]*>([\s\S]*?)<\/year>/));
    r.firstAuthor = strip(first(body, /<surname>([\s\S]*?)<\/surname>/));
    r.source = strip(first(body, /<source[^>]*>([\s\S]*?)<\/source>/));
    r.text = strip(body.replace(/<label>[\s\S]*?<\/label>/, ""));
    // Some reference lists carry the ids only as text ("doi: 10.1136/...", "PMID: 11302887"): read them from there.
    if (!r.doi) { const d = r.text.match(/\b10\.\d{4,9}\/[^\s"<>]+/); if (d) r.doi = d[0].replace(/[.)\],;]+$/, ""); }
    if (!r.pmid) { const d = r.text.match(/\bPMID:?\s*(\d{6,9})\b/i); if (d) r.pmid = d[1]; }
    if (!r.pmcid) { const d = r.text.match(/\bPMC\s?(\d{4,9})\b/); if (d) r.pmcid = "PMC" + d[1]; }
    refs[m[1]] = r;
  }
  return refs;
}

const DROP = /<(table-wrap|fig|disp-formula|supplementary-material|graphic|media|ref-list|fn-group|table)\b[\s\S]*?<\/\1>/g;

/**
 * The text: [{name, paragraphs: [[sentence...], ...]}] with citation markers removed,
 * and the citations: [{n, section, sentence, refs: [refId...], label}].
 */
export function body(xml) {
  const abs = first(xml, /<abstract(?![^>]*abstract-type="(?:graphical|teaser)")[^>]*>([\s\S]*?)<\/abstract>/);
  const bod = first(xml, /<body>([\s\S]*?)<\/body>/);
  const sections = []; const citations = [];
  const order = [...xml.matchAll(/<ref\s[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  const add = (name, html) => {
    html = html.replace(DROP, " ");
    let sec = null; let current = name;
    for (const m of html.matchAll(/<title>([\s\S]*?)<\/title>|<p\b[^>]*>([\s\S]*?)<\/p>/g)) {
      if (m[1] !== undefined) { current = strip(m[1]) || current; sec = null; continue; }
      // Mark citations, then strip the other tags.
      const mark = (attrs, label) => {
        if (!/ref-type="bibr"/.test(attrs)) return label || "";
        const rid = (attrs.match(/\brid="([^"]+)"/) || [])[1] || "";
        const l0 = strip(label);
        // A superscript label (<xref><sup>1</sup></xref>) gets brackets, so it does not read as part of the word.
        const l = /<sup\b/i.test(label) && l0 ? "[" + l0 + "]" : l0;
        // One xref whose label is a range ("1-9") names the whole run of references.
        const rg = l0.match(/^(\d+)\s*[–—-]\s*(\d+)$/);
        const p = order.indexOf(rid);
        if (rg && !/\s/.test(rid) && p >= 0 && +rg[2] > +rg[1] && +rg[2] - +rg[1] <= 30) {
          return order.slice(p, p + (+rg[2] - +rg[1]) + 1).map((r, k) => "⟦" + r + "|" + (k === 0 ? l : "") + "⟧").join("");
        }
        return "⟦" + rid + "|" + l + "⟧";
      };
      const marked = m[2].replace(/<xref\b([^>]*?)\/>/g, (_, a) => mark(a, ""))
        .replace(/<xref\b([^>]*)>([\s\S]*?)<\/xref>/g, (_, a, l) => mark(a, l))
        // A range like [4-7] names only its ends: add the references between them.
        .replace(/⟦([^|⟧]+)\|([^⟧]*)⟧\s*[–—-]\s*⟦([^|⟧]+)\|([^⟧]*)⟧/g, (all, a, la, b, lb) => {
          const p = order.indexOf(a), q = order.indexOf(b);
          if (p < 0 || q <= p || q - p > 30) return all;
          return order.slice(p, q + 1).map((r, k) => "⟦" + r + "|" + (k === 0 ? la + "–" + lb : "") + "⟧").join("");
        })
        // Superscript citations (Vancouver style) get brackets, so "90.4%18" reads "90.4%[18]".
        .replace(/<sup>((?:\s*⟦[^⟧]*⟧\s*[,;–—-]?\s*)+)<\/sup>/g, "[$1]");
      const text = decode(marked.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim()
        // A citation after the full stop ("response.1 Next") belongs to the sentence before it: move it inside.
        .replace(/([.!?])((?:\s*\[?\s*⟦[^⟧]*⟧[\s,;–—-]*\]?)+)(?=\s+[A-Z(“"]|$)/g, (_, p, cites) => " " + cites.trim() + p)
        .replace(/\s+([.!?])/g, "$1").replace(/ {2,}/g, " ");
      if (!text) continue;
      if (!sec) { sec = { name: current, paragraphs: [] }; sections.push(sec); }
      const sents = [];
      for (const s of sentences(text)) {
        const refs = [...s.matchAll(/⟦([^|⟧]+)\|([^⟧]*)⟧/g)];
        // Keep the visible label, like [12] or (Smith 2020), in the readable sentence.
        const shown = s.replace(/⟦([^|⟧]+)\|([^⟧]*)⟧/g, (_, r, l) => l).replace(/\s+/g, " ").trim();
        const clean = s.replace(/⟦[^⟧]*⟧/g, "").replace(/\s*[\[(]\s*[,;–\-\s]*[\])]/g, "").replace(/\s+([.,;:])/g, "$1").replace(/\s+/g, " ").trim();
        sents.push(clean);
        if (refs.length) citations.push({ n: citations.length + 1, section: current, sentence: clean, shown, refs: [...new Set(refs.flatMap((r) => r[1].split(/\s+/)))], labels: refs.map((r) => r[2]) });
      }
      sec.paragraphs.push(sents);
    }
  };
  if (abs) add("Abstract", abs);
  if (bod) add("Introduction", bod);
  return { sections, citations };
}

/** Everything a paper agent needs, as JSON. */
export function paperText(xml) {
  const m = meta(xml); const { sections } = body(xml);
  return { ...m, sections: sections.map((s) => ({ name: s.name, sentences: s.paragraphs.flat() })) };
}

/** Plain text of a paperText() result, for the quote check. */
export function plain(paper) {
  return (paper.sections || []).map((s) => s.sentences.join(" ")).join("\n");
}
