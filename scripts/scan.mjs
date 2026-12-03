// Scan a citing paper: ask a sample of its cited papers (open full text only) whether they support the citing sentence.
//   HK_RELAY_TOKEN=... node scripts/scan.mjs <PMCID> [pairs=12] [seed=1]
import { citingPaper } from "../shared/citing.js";
import { lookup, fullTextXML, readPaper } from "../shared/europepmc.js";
import { plain } from "../shared/jats.js";
import { parseAnswer, decide } from "../shared/textmatch.js";
import { paperAgent, usage } from "../eval/agent.mjs";
const [id, nPairs = "12", seed = "1"] = process.argv.slice(2);
const info = await lookup(id);
const p = citingPaper(await fullTextXML(info.pmcid), { papers: {}, library: "https://x/library/oa_library" });
let s = +seed; const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
const pairs = []; for (const c of p.citations) for (const rid of c.refs) { const r = p.refs[rid]; if (r.pmcid || r.pmid || r.doi) pairs.push({ c, rid, r }); }
for (let i = pairs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pairs[i], pairs[j]] = [pairs[j], pairs[i]]; }
const out = []; const tally = {};
for (const x of pairs) {
  if (out.length >= +nPairs) break;
  const paper = await readPaper(x.r.pmcid || x.r.pmid || x.r.doi).catch(() => null);
  if (!paper || paper.textKind !== "full") continue;
  const a = await paperAgent(paper, x.c.sentence);
  const ans = parseAnswer(a.text); const d = decide(ans, plain(paper));
  tally[d.label] = (tally[d.label] || 0) + 1;
  out.push({ n: x.c.n, ref: x.r.label, label: d.label, verdict: ans.verdict, sentence: x.c.sentence, cited: paper.title, quote: ans.quote, why: ans.why });
  console.error(out.length, d.label, ans.verdict, "|", x.c.sentence.slice(0, 90), "->", paper.title.slice(0, 60));
}
console.log(JSON.stringify({ id, title: p.meta.title, citations: p.citations.length, tally, usage, out }));
