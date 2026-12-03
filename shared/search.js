// Passage search over one paper: BM25 on sentence windows. No model, runs anywhere.

const STOP = new Set("a an and are as at be by for from has have in is it its of on or that the this to was were with which we our these those than not no into using use used between after before during per vs via".split(" "));

export function tokens(text) {
  return String(text || "").toLowerCase().normalize("NFKC")
    .replace(/[^a-z0-9%.\- ]+/g, " ").split(/\s+/)
    .map((w) => w.replace(/^[.\-]+|[.\-]+$/g, ""))
    .filter((w) => w && !STOP.has(w))
    .map((w) => w.length > 4 ? w.replace(/(ies|es|s|ing|ed)$/, "") : w);
}

/**
 * Build an index over passages: [{id, section, text}].
 */
export function buildIndex(passages) {
  const docs = passages.map((p) => ({ ...p, toks: tokens(p.text) }));
  const df = new Map();
  for (const d of docs) for (const w of new Set(d.toks)) df.set(w, (df.get(w) || 0) + 1);
  const avg = docs.reduce((n, d) => n + d.toks.length, 0) / Math.max(1, docs.length);
  return { docs, df, avg, n: docs.length };
}

export function search(index, query, k = 4) {
  const q = [...new Set(tokens(query))];
  const k1 = 1.4, b = 0.75;
  const scored = index.docs.map((d) => {
    let s = 0;
    const tf = new Map();
    for (const w of d.toks) tf.set(w, (tf.get(w) || 0) + 1);
    for (const w of q) {
      const f = tf.get(w); if (!f) continue;
      const df = index.df.get(w) || 0;
      const idf = Math.log(1 + (index.n - df + 0.5) / (df + 0.5));
      s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.toks.length / index.avg));
    }
    return { d, s };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k);
  return scored.map(({ d, s }) => ({ id: d.id, section: d.section, text: d.text, score: +s.toFixed(2) }));
}

/** Split sentences into overlapping windows of up to 3 sentences so a passage keeps context. */
export function windows(sentences, section = "", size = 3) {
  const out = [];
  for (let i = 0; i < sentences.length; i += 2) {
    out.push({ id: section + "#" + i, section, text: sentences.slice(i, i + size).join(" ") });
    if (i + size >= sentences.length) break;
  }
  return out;
}
