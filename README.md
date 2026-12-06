# Ask the Source

Every citation, asked to the paper it cites.

Two published papers cite the same asthma study for opposite claims: one says ACE2 is higher in asthma, the other says it is lower. Ask the study's own agent and it quotes its own result: "The expression of ACE2 and TMPRSS2 did not differ significantly in health and in asthma." Ask the Source does this for every citation in a paper. It finds the agent of the cited paper on another website, asks it three times in parallel, and lets code, not a model, set the colour. A colour only counts if its quote is found word for word in the paper, and again in Europe PMC's own copy.

- Live: https://hk-cognizant-agenticweb.fly.dev
- Paper agents (a second, separate site): https://ask-the-source-papers.netlify.app/
- Code (MIT): https://github.com/ToukoUrsin/ask-the-source

Built by Touko Ursin with AI agents (Claude).

## How it works

Both sites follow the [agentic web](https://github.com/cognizant-ai-labs/agentic-web) spec (MVP Profile 0.3) and run its browser runtime (vendored in `vendor/agentify-website`, Apache 2.0).

1. **Each cited paper has its own agent site** (`kit/agentify-paper.mjs`). It has a manifest, a network, the paper's open-access text from Europe PMC, and an action bridge so other origins can call `read_paper`. The agent reads its own paper and nothing else. Papers without their own site are answered by a library agent that reads Europe PMC live: the full text when it is open, otherwise the abstract.
2. **The checker** (`site/`) finds the paper's agent in the public index (`index.json`) by PMCID, PMID or DOI, shows a consent card naming the other site, and asks it **three times in parallel**. Each request has the citing sentence with the cited spot marked `[this paper]`, the sentence before it, and a note when several works are cited together (`shared/prompts.js`).
3. **Code sets the colour** (`site/check.js`). Each answer is `VERDICT / QUOTE / WHY`. An answer whose quote is not in the paper's text does not count, and the majority of the counted answers decides. The page shows how many agree.
4. **Nothing rests on trusting the paper agent's site.** The index publishes the SHA-256 of each agent's text, and the page hashes the text it read and compares. A hash from the same host only proves the site agrees with itself, so the page also fetches Europe PMC's own copy of the paper: it finds the quote there, and counts how many of the agent's sentences are word for word in Europe PMC's copy (for example "133 of 133"). If a check fails, the answer is downgraded and the page says why.
5. **Unpublished manuscripts too.** A reviewer can paste a draft with numbered citations and a numbered reference list (`site/manuscript.js`). The page writes it as minimal JATS, reads it with the same code as a published paper, finds each reference in Europe PMC by DOI, PMID or title, and checks it the same way. The draft stays in the browser: only each citing sentence goes to the cited paper's agent (and the model it runs), after the consent card, and each reference's DOI or title goes to Europe PMC to find it. "Try an example draft" shows it with three real references.
6. **The checker's own agent** (`source_checker.hocon`) has three website actions, `check_citation`, `list_citations` and `link_paper`, so you can ask it in plain words ("Check citation 9"). For any other question about a cited paper ("ask the paper behind citation 9 what difference it reports"), `link_paper` binds the network's `cited_paper` link slot to that paper's agent and the checker agent asks it itself, agent to agent, after the consent card. No colour is set from those answers.

## Measured on 606 real citations labelled by experts

`eval/ci/` runs the check on the CITEINTEGRITY test split (Sarol et al., Bioinformatics 2024, MIT): 606 real citation contexts from published papers, each labelled by the dataset's expert annotators as accurate or as one of the errors (irrelevant source, not substantiated, contradicts, and minor ones). The primary metric (F1 on major errors) and the method were fixed in writing before the single test run (`eval/ci/PREREGISTER.md`). The prompts were tuned only on the dev split.

| Check | Catches source does not back | False alarm on correct | F1 (95% CI) |
|---|---|---|---|
| **This site: the paper's own agent, 3 answers, majority** | 80.2% (73/91) | 15.8% (61/386) | 0.65 (0.58–0.71) |
| One answer from the paper's own agent | 80.2% | 16.8% | 0.64 (0.58–0.72) |
| Same model, whole paper in one prompt (baseline) | 73.6% | 16.8% | 0.60 (0.54–0.66) |

The agent design scores +0.05 F1 above the one-prompt baseline, but the 95% interval (−0.01 to +0.10) includes zero: **it ties, it does not beat, one well-prompted model call.** What the agents add is how each answer arrives: from the paper's own site, with a quote code finds word for word, three times, then checked against Europe PMC's copy. The 3 answers agree on backed or not backed for 550 of 605 citations (90.9%). It catches irrelevant sources best (49/50) and contradictions worst (5/12). Minor errors are not what it is built for (30/129). 1 citation was refused by the model provider's biology filter and counts as a miss. Every number is in `numbers.json` (block `citeintegrity`); `eval/ci/RESULTS.md` has the full table.

```
node eval/ci/run.mjs --split test --conds full2,agent3v1,agent3v3   # resumable; relay token in .relay-token
node eval/ci/score.mjs --write         # scores eval/ci/out/answers.jsonl (all 606 × 3 raw answers, in the repo) and merges into numbers.json
node eval/ci/cases.mjs                 # writes site/data/cases.json (the cases on the first screen)
```

An earlier measurement on SciFact (claim and abstract pairs, v1 agent) is kept on the site under "Earlier measurement" and in `numbers.json`.

## Give a paper an agent

```
node kit/agentify-paper.mjs PMC10057489 --out out --url https://you.github.io/papers/
```

Only open-access papers with a Creative Commons licence are agentified. Each paper gets a v1 agent (`<PMCID>/paper`, passage search) and a v3 agent (`<PMCID>/v3/paper`, reads the whole paper), plus `text.json` and its SHA-256 in `index.json`. The live paper agents are the papers in `papers.txt` plus the cited papers of the cases, deployed as static files to Netlify.

## Run locally

```
node scripts/build-site.mjs          # copies shared code and the runtime into site/, builds the network
npx serve site                       # any static server
```

On the live site the page pays for a small model through the runtime's publisher-funded route option, rate-limited (`deploy/default.conf.template`: 120 calls a minute per visitor, spread over several relay tokens under one spending cap), so a visitor needs no key. Run locally, set your own key in ⚙ AI model settings. The page opens with recorded runs made through the same pipeline; any of them can be re-run live.

## Limits

- Paper agents are unofficial: generated from open-access texts, not run by the papers' authors.
- It ties a single well-prompted model call on accuracy (above). Contradictions are the hardest: it flagged 5 of 12.
- Orange ("not backed") is not proof of a wrong citation: 15.8% of correct citations get flagged.
- Tables and figures are not in the agents' text, so a number that appears only in a table is missed (citation 9 in the example review is one).
- A pasted manuscript needs numbered citations ([1], [2,3], [4-6]) and a numbered reference list; author-year citations are not read yet.
- When a cited paper's full text is not open, the library agent reads its abstract. Not finding the claim in an abstract is shown as "Can't check", never orange.
- Verdicts can change between runs: the model is sampled (temperature 1), which is why the page asks three times and shows the agreement.
- The site's paid route runs gpt-6-luna. With your own key, you pick the model.
- Runtime patches (in `vendor/agentify-website/runtime`): the LangChain runner takes `temperature` from the network's `llm_config` (it was fixed at 0), the agents panel shows the address of the paper agent asked last when several share one host, action data may be up to 512 KB (was 64 KB) so a long paper's agent can return its whole text, and a busy model route (429) is retried before the visitor sees a plain message.
- Opening another paper needs open-access full text in PubMed Central. Preprints are refused with a reason. A typed title opens Europe PMC's best match, labelled as such.

## Data and licences

- Paper texts: Europe PMC open-access subset, each under its own Creative Commons licence (shown on every paper page).
- CITEINTEGRITY: Sarol et al. 2024, MIT. SciFact: Wadden et al. 2020, AllenAI, CC BY-NC 2.0.
- Code: MIT. `vendor/agentify-website`: Apache 2.0, from cognizant-ai-labs/agentic-web.
