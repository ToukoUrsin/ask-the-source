#!/usr/bin/env node
// Agentify a paper: publish an agent site for any open-access paper, ready for GitHub Pages or any static host.
//
//   node kit/agentify-paper.mjs <PMCID|PMID|DOI>... --out site [--url https://you.github.io/papers/] [--llm https://your.site/llm]
//
// For each paper it writes <out>/<PMCID>/ with the paper's text (text.json), a page, agent-manifest.json,
// paper.network.json and the action bridge, so other sites' agents can ask the paper whether it supports a claim.
// It also writes <out>/index.json, the list of paper agents a checker can look up by PMCID, PMID or DOI,
// the open-access library agent (<out>/library/), and one shared copy of the browser runtime.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readPaper, sourceUrl } from "../shared/europepmc.js";
import { paperAgentRules, LIBRARY_RULES, paperAgentRulesV3, LIBRARY_RULES_V3 } from "../shared/prompts.js";
import crypto from "node:crypto";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const VENDOR = path.join(ROOT, "vendor/agentify-website");

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v; };
const OUT = path.resolve(opt("--out", "site"));
const URL_BASE = opt("--url", "");
// --llm <url>: a model route the publisher pays for (spec llm_router.publisher_funded), so visitors need no key.
const LLM = opt("--llm", "");
const OTARI = "https://api.otari.ai/api/v1";
const ids = args.filter((a) => !a.startsWith("--"));
if (!ids.length && !fs.existsSync(path.join(OUT, "index.json"))) { console.error("usage: agentify-paper.mjs <PMCID|PMID|DOI>... --out <dir> [--url <public url of out>]"); process.exit(1); }

const OPEN = /creativecommons\.org|\bcc[ -]?(by|0)\b|public domain/i;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof s === "string" ? s : JSON.stringify(s, null, 2) + "\n"); };
const hoconString = (s) => '"""' + String(s).replace(/"""/g, '" " "') + '"""';

function copyDir(from, to) { fs.cpSync(from, to, { recursive: true }); }

function sharedFiles() {
  copyDir(path.join(VENDOR, "runtime"), path.join(OUT, "runtime"));
  for (const f of ["search.js", "textmatch.js", "jats.js", "europepmc.js", "paper-actions.js", "library-actions.js", "prompts.js"]) {
    fs.copyFileSync(path.join(ROOT, "shared", f), path.join(OUT, "lib", f));
  }
  for (const f of ["paper-page.js", "kit.css"]) fs.copyFileSync(path.join(HERE, "site", f), path.join(OUT, "lib", f));
  write(path.join(OUT, ".nojekyll"), "");
  write(path.join(OUT, "links.json"), { networks: {} });
  // Other sites' agents read these files from the browser: Netlify and similar hosts need CORS turned on (GitHub Pages sends it already).
  write(path.join(OUT, "_headers"), "/*\n  Access-Control-Allow-Origin: *\n");
}

function manifest({ name, front, description, samples, module, tools = ["find_passages"] }) {
  return {
    brand: description.brand,
    networks: [{ name, front_man: front, hocon: "./" + name + ".network.json", description: description.text, tags: ["agentified-website", "paper-agent"], sample_queries: samples }],
    llm_router: LLM ? { base_url: LLM, publisher_funded: true, mock: false, byok_router: OTARI, note: "The publisher pays for a small model, rate-limited per visitor. Use your own key in Developer settings for more." } : { base_url: OTARI, mock: false, byok_router: OTARI },
    allowed_peers: [],
    peer_policy: { mode: "closed", deny_origins: [], note: "Calls no other sites. Any site may ask this paper's agent; it answers only from the paper's own text." },
    agent_mcp: { protocol: "nsdeploy-agent-mcp/v1", network: name, front_man: front, available: false, reason: "This is a static bundle; a public MCP facade requires an application host." },
    linking: { protocol: "nsdeploy-link/v1", exports: [{ network: name, front_man: front, aliases: [name, front], url: name }], imports: [], link_updates: { mode: "browser-local" } },
    deployment: { mode: "static", self_contained_runtime: true, browser_mock: false, direct_byok: true, direct_mcp_requires_cors: true, public_mcp_facade: false },
    actions: { version: 1, module: module, bridge: "./bridge/action-bridge.html", agentTools: tools },
  };
}

function hocon({ description, samples, front, frontDescription, instructions, llm = '{ "model_name": "alibaba/qwen3.8-flash" }' }) {
  return [
    "# Written by kit/agentify-paper.mjs. Build: node vendor/agentify-website/scripts/build_network.mjs <this file> --manifest agent-manifest.json",
    "{",
    '    "metadata": {',
    '        "description": ' + JSON.stringify(description) + ",",
    '        "sample_queries": ' + JSON.stringify(samples),
    "    },",
    '    "llm_config": ' + llm + ",",
    '    "max_steps": 8,',
    '    "tools": [',
    "        {",
    '            "name": ' + JSON.stringify(front) + ",",
    '            "function": {',
    '                "description": ' + JSON.stringify(frontDescription) + ",",
    '                "parameters": { "type": "object", "properties": { "request": { "type": "string", "description": "The claim to check, in plain language." } }, "required": ["request"] }',
    "            },",
    '            "instructions": ' + hoconString(instructions) + ",",
    '            "tools": []',
    "        }",
    "    ]",
    "}",
    "",
  ].join("\n");
}

function build(dir, name, depth = 2) {
  const out = execFileSync(process.execPath, [path.join(VENDOR, "scripts/build_network.mjs"), path.join(dir, name + ".hocon"), "--manifest", path.join(dir, "agent-manifest.json"), "--runtime", path.join(OUT, "runtime")], { encoding: "utf8" });
  // One shared runtime for every paper: point the bridge page at it.
  const bridge = path.join(dir, "bridge/action-bridge.html");
  fs.writeFileSync(bridge, fs.readFileSync(bridge, "utf8").replace('src="../runtime/action-bridge.js"', 'src="' + "../".repeat(depth) + 'runtime/action-bridge.js"'));
  return out;
}

function page({ title, eyebrow, byline, lead, facts, note }) {
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    "<title>" + esc(title) + " · paper agent</title>\n" +
    '<meta name="description" content="' + esc(lead) + '">\n<link rel="stylesheet" href="../lib/kit.css">\n<script type="module" src="../lib/paper-page.js"></script>\n</head>\n<body>\n<main>\n' +
    "<h1>" + esc(title) + "</h1>\n" + '<p class="byline">' + esc([eyebrow, byline].filter(Boolean).join(" · ")) + "</p>\n" +
    '<p class="lead">' + esc(lead) + "</p>\n<dl>\n" + facts.map(([k, v]) => "<dt>" + esc(k) + "</dt><dd>" + v + "</dd>").join("\n") + "\n</dl>\n" +
    '<section id="assistant" aria-labelledby="ask"><h2 id="ask">Ask it yourself</h2><p id="assistant-status">Loading the agent…</p><div id="agent-app"></div></section>\n' +
    '<p class="note">' + note + "</p>\n</main>\n</body>\n</html>\n";
}

const SITE_ACTIONS = (mod, call) => '// The page\'s own copy of the shared action, for the chat on this page.\nimport { ' + mod + ' } from "../lib/' + (mod === "findPassagesAction" ? "paper-actions.js" : "library-actions.js") + '";\nexport function registerActions(actions) {\n  actions.register(' + call("local-only") + ');\n}\n';
const BRIDGE_ACTIONS = (mod, call) => '// Shared with every site through the action bridge: the paper text is public, so any origin may ask.\nimport { ' + mod + ' } from "../../lib/' + (mod === "findPassagesAction" ? "paper-actions.js" : "library-actions.js") + '";\nexport function registerActions(actions) {\n  actions.register(' + call("bridge", '["*"]') + ');\n}\n';

async function agentify(input, index) {
  const p = await readPaper(input);
  if (!p) return console.error("skip " + input + ": Europe PMC does not know it");
  const id = p.ids.pmcid || p.ids.pmid;
  if (p.textKind !== "full") return console.error("skip " + input + ": no open-access full text (only " + p.textKind + ")");
  if (!OPEN.test(p.license || "")) return console.error("skip " + input + ": licence '" + (p.license || "none") + "' does not allow republishing its text");
  const dir = path.join(OUT, id);
  const title = p.title;
  const byline = [p.authors.slice(0, 3).join(", ") + (p.authors.length > 3 ? " et al." : ""), p.journal, p.year].filter(Boolean).join(" · ");
  write(path.join(dir, "text.json"), { ...p, generated: new Date().toISOString().slice(0, 10), generator: "agentify-paper kit" });
  const samples = ["Does this paper support this claim? Claim: \"...\"", "What did this paper measure, and in whom?"];
  write(path.join(dir, "paper.hocon"), hocon({ description: "Ask this paper whether it supports a claim. It answers only from its own text, with a quote.", samples, front: "paper_agent",
    frontDescription: "Says whether this paper supports a claim, with a sentence quoted word for word from the paper.", instructions: paperAgentRules(title) }));
  write(path.join(dir, "agent-manifest.json"), manifest({ name: "paper", front: "paper_agent", description: { brand: title.slice(0, 80), text: "Ask \"" + title + "\" whether it supports a claim." }, samples, module: "./site-actions.js" }));
  const call = (avail, callers) => 'findPassagesAction(new URL("' + (avail === "bridge" ? "../" : "./") + '", import.meta.url).href, "' + avail + '"' + (callers ? ", " + callers : "") + ")";
  write(path.join(dir, "site-actions.js"), SITE_ACTIONS("findPassagesAction", call));
  write(path.join(dir, "links.json"), { networks: {} });
  write(path.join(dir, "bridge/bridge-actions.js"), BRIDGE_ACTIONS("findPassagesAction", call));
  const url = URL_BASE ? new URL(id + "/", URL_BASE).href : "./" + id + "/";
  write(path.join(dir, "index.html"), page({ title, eyebrow: "Paper agent", byline,
    lead: "Other sites' agents can ask this paper whether it supports a claim. It answers only from the paper's own open-access text and quotes it word for word, so the caller can check.",
    facts: [["Agent URL", "<code>" + esc(url + "paper") + "</code>"], ["Text", esc(p.textKind === "full" ? "Full open-access text" : "Abstract") + ' · <a href="text.json">text.json</a>'],
      ["Source", '<a href="' + esc(p.source) + '">Europe PMC</a>' + (p.ids.doi ? ' · <a href="https://doi.org/' + esc(p.ids.doi) + '">doi:' + esc(p.ids.doi) + "</a>" : "")],
      ["Licence", p.license.startsWith("http") ? '<a href="' + esc(p.license) + '">' + esc(p.license.replace(/^https?:\/\//, "")) + "</a>" : esc(p.license)]],
    note: "Unofficial. Made with the agentify-paper kit from the open-access text in Europe PMC; not written or run by the authors. Authors can publish their own with the same kit." }));
  const log = build(dir, "paper");
  // v3 (what the checker uses since the upgrade): the agent reads its whole paper with read_paper and answers on the
  // citation-integrity scale, sampled at temperature 1 so a caller can take a majority of several answers. Own folder, so v1 callers are untouched.
  const d3 = path.join(dir, "v3");
  write(path.join(d3, "paper.hocon"), hocon({ description: "Ask this paper whether it backs what a citing sentence cites it for. It reads its own whole text and answers with a quote.", samples, front: "paper_agent",
    frontDescription: "Says whether this paper backs what a citing sentence cites it for, with a sentence quoted word for word from the paper.", instructions: paperAgentRulesV3(title), llm: '{ "model_name": "gpt-6-luna", "temperature": 1 }' }));
  write(path.join(d3, "agent-manifest.json"), manifest({ name: "paper", front: "paper_agent", description: { brand: title.slice(0, 80), text: "Ask \"" + title + "\" whether it backs a citation." }, samples, module: "./site-actions.js", tools: ["read_paper"] }));
  const call3 = (avail, callers) => 'readPaperAction(new URL("' + (avail === "bridge" ? "../../" : "../") + '", import.meta.url).href, "' + avail + '"' + (callers ? ", " + callers : "") + ")";
  write(path.join(d3, "site-actions.js"), '// The v3 agent\'s action: read the whole paper (text.json one folder up).\nimport { readPaperAction } from "../../lib/paper-actions.js";\nexport function registerActions(actions) {\n  actions.register(' + call3("local-only") + ');\n}\n');
  write(path.join(d3, "links.json"), { networks: {} });
  write(path.join(d3, "bridge/bridge-actions.js"), '// Shared with every site through the action bridge: the paper text is public, so any origin may ask.\nimport { readPaperAction } from "../../../lib/paper-actions.js";\nexport function registerActions(actions) {\n  actions.register(' + call3("bridge", '["*"]') + ');\n}\n');
  build(d3, "paper", 3);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, "text.json"))).digest("hex");
  index.papers[id] = { title, year: p.year, pmcid: p.ids.pmcid, pmid: p.ids.pmid, doi: (p.ids.doi || "").toLowerCase(), license: p.license, agent: url + "paper", agent3: url + "v3/paper", text: url + "text.json", sha256 };
  console.log("ok " + id + "  " + title.slice(0, 70) + (/warn/i.test(log) ? "\n" + log.split("\n").filter((l) => /warn/i.test(l)).join("\n") : ""));
}

function library(index) {
  const dir = path.join(OUT, "library");
  const samples = ["Paper PMC10057489. Does this paper support this claim? Claim: \"...\""];
  write(path.join(dir, "oa_library.hocon"), hocon({ description: "Ask any paper in Europe PMC whether it supports a claim. Answers only from the paper's open text, with a quote.", samples, front: "library_agent",
    frontDescription: "Says whether a paper, named by PMCID, PMID or DOI, supports a claim, with a sentence quoted word for word from its open text.", instructions: LIBRARY_RULES }));
  write(path.join(dir, "agent-manifest.json"), manifest({ name: "oa_library", front: "library_agent", description: { brand: "Open-access library agent", text: "Ask any open-access paper in Europe PMC whether it supports a claim." }, samples, module: "./site-actions.js" }));
  const call = (avail, callers) => 'libraryAction("' + avail + '"' + (callers ? ", " + callers : "") + ")";
  write(path.join(dir, "site-actions.js"), SITE_ACTIONS("libraryAction", call));
  write(path.join(dir, "links.json"), { networks: {} });
  write(path.join(dir, "bridge/bridge-actions.js"), BRIDGE_ACTIONS("libraryAction", call));
  const url = URL_BASE ? new URL("library/", URL_BASE).href : "./library/";
  write(path.join(dir, "index.html"), page({ title: "Open-access library agent", eyebrow: "Library agent", byline: "",
    lead: "For papers that have no agent of their own: ask about any paper Europe PMC can open, by PMCID, PMID or DOI. It reads the full open-access text when there is one, otherwise the abstract.",
    facts: [["Agent URL", "<code>" + esc(url + "oa_library") + "</code>"], ["Text", 'Read live from <a href="https://europepmc.org/RestfulWebService">Europe PMC</a>']],
    note: "Unofficial. Made with the agentify-paper kit." }));
  build(dir, "oa_library");
  index.library = url + "oa_library";
  const d3 = path.join(OUT, "library3");
  write(path.join(d3, "oa_library.hocon"), hocon({ description: "Ask any paper in Europe PMC whether it backs what a citing sentence cites it for. Reads the paper's whole open text and answers with a quote.", samples, front: "library_agent",
    frontDescription: "Says whether a paper, named by PMCID, PMID or DOI, backs what a citing sentence cites it for, with a sentence quoted word for word from its open text.", instructions: LIBRARY_RULES_V3, llm: '{ "model_name": "gpt-6-luna", "temperature": 1 }' }));
  write(path.join(d3, "agent-manifest.json"), manifest({ name: "oa_library", front: "library_agent", description: { brand: "Open-access library agent", text: "Ask any open-access paper in Europe PMC whether it backs a citation." }, samples, module: "./site-actions.js", tools: ["read_paper"] }));
  const call3 = (avail, callers) => 'libraryReadAction("' + avail + '"' + (callers ? ", " + callers : "") + ")";
  write(path.join(d3, "site-actions.js"), '// The page\'s own copy of the shared action.\nimport { libraryReadAction } from "../lib/library-actions.js";\nexport function registerActions(actions) {\n  actions.register(' + call3("local-only") + ');\n}\n');
  write(path.join(d3, "links.json"), { networks: {} });
  write(path.join(d3, "bridge/bridge-actions.js"), '// Shared with every site through the action bridge.\nimport { libraryReadAction } from "../../lib/library-actions.js";\nexport function registerActions(actions) {\n  actions.register(' + call3("bridge", '["*"]') + ');\n}\n');
  build(d3, "oa_library");
  index.library3 = (URL_BASE ? new URL("library3/", URL_BASE).href : "./library3/") + "oa_library";
}

function listPage(index) {
  const rows = Object.entries(index.papers).sort((a, b) => a[1].title.localeCompare(b[1].title))
    .map(([id, p]) => '<li><a href="' + esc(id) + '/">' + esc(p.title) + "</a> <span>" + esc([p.year, id].join(" · ")) + "</span></li>").join("\n");
  write(path.join(OUT, "index.html"), '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Paper agents</title><link rel="stylesheet" href="lib/kit.css"></head><body><main>\n' +
    "<h1>" + Object.keys(index.papers).length + " papers that answer for themselves</h1>\n" +
    '<p class="lead">Each paper below has its own agent site. Other sites\' agents can ask it whether it supports a claim; it answers from its own open-access text, with a quote. Machine-readable list: <a href="index.json">index.json</a>. Papers without an agent: the <a href="library/">library agent</a>.</p>\n<ul class="papers">\n' + rows + "\n</ul>\n" +
    '<p class="note">Unofficial agents, made with the agentify-paper kit from open-access texts in Europe PMC.</p>\n</main></body></html>\n');
}

fs.mkdirSync(path.join(OUT, "lib"), { recursive: true });
sharedFiles();
const indexFile = path.join(OUT, "index.json");
const index = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, "utf8")) : { protocol: "paper-agents/v1", papers: {} };
for (const id of ids) {
  try { await agentify(id, index); } catch (e) { console.error("fail " + id + ": " + e.message); }
}
library(index);
index.updated = new Date().toISOString();
write(indexFile, index);
listPage(index);
