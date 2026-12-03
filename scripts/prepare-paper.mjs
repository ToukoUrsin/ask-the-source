// Prepare a citing paper for the site: node scripts/prepare-paper.mjs <PMCID> <index.json path or URL> [out]
import fs from "node:fs";
import { citingPaper } from "../shared/citing.js";
import { lookup, fullTextXML } from "../shared/europepmc.js";
const [id, indexSrc, out = "site/data/flagship.json"] = process.argv.slice(2);
const index = /^https?:/.test(indexSrc) ? await (await fetch(indexSrc)).json() : JSON.parse(fs.readFileSync(indexSrc, "utf8"));
const info = await lookup(id);
if (!info?.openAccess) throw new Error("no open full text for " + id);
const p = citingPaper(await fullTextXML(info.pmcid), index);
fs.writeFileSync(out, JSON.stringify(p));
const refs = Object.values(p.refs);
console.log(JSON.stringify({ title: p.meta.title, citations: p.citations.length, refs: refs.length, own_agent: refs.filter((r) => r.agent?.kind === "paper").length, library: refs.filter((r) => r.agent?.kind === "library").length, none: refs.filter((r) => !r.agent).length }));
