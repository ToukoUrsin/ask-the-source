# Ask the Source

Every citation, asked to the paper it cites.

Open a paper, click a sentence that cites another paper, and the cited paper answers for itself through its own agent, on its own website, with a short quote copied from its text. Code on the page then checks that quote word for word against the cited paper. Green means the source states it. Orange means the source's agent found no sentence that states it. Red means the source says the opposite. Grey means it can't be checked: no ID, no open text, or only an abstract that does not state it.

- Live: https://hk-cognizant-agenticweb.fly.dev
- Paper agents (a second, separate site): https://ask-the-source-papers.netlify.app/

Built by Touko Ursin with AI agents (Claude).

## How it works

Both sites follow the [agentic web](https://github.com/cognizant-ai-labs/agentic-web) spec and run its browser runtime (vendored in `vendor/agentify-website`, Apache 2.0).

1. **The checker** (`site/`) is an agentic website. Its network `source_checker.hocon` has one agent with three website actions (`get_citation`, `record_verdict`, `list_citations`) and a link slot `cited_paper`.
2. **Each cited paper gets its own agent site** (`kit/agentify-paper.mjs`). It has a manifest, a network and the paper's open-access text from Europe PMC, plus an action bridge so other origins can call `find_passages`. Papers without their own site are answered by a library agent, which reads Europe PMC live: the full text when it is open, otherwise the abstract.
3. For each citation, `get_citation` finds the cited paper's agent in the public index (`index.json`) by PMCID, PMID or DOI and binds the `cited_paper` slot to it, like a hyperlink. The runtime shows a consent card before it contacts the other origin.
4. The paper agent searches its own text (BM25 over sentence windows) and answers `VERDICT / QUOTE / WHY`.
5. `record_verdict` is plain code. It checks the quote against the cited paper's text. No exact quote means no green.

## Measured

`eval/` runs the same model three ways on SciFact dev (expert-labelled claim and paper pairs): with the title only, reading the whole abstract in one prompt (the strongest naive baseline), and as a paper agent with search and the quote check. `eval/score.mjs` writes `numbers.json`, and the site reads every number from it.

| Condition | Says "supported" wrongly (green) | Accuracy |
|---|---|---|
| Claim and title only | 14.4% (29/202) | 69.7% |
| Whole abstract in one prompt (strongest baseline) | 2.5% (5/202) | 79.1% |
| Paper agent + quote check (this site) | 2.5% (5/202) | 77.1% |

The paper agent is as safe as reading the whole abstract and much safer than judging from the title, but it does not beat the whole-abstract prompt on accuracy (95% intervals overlap: 72.3%–81.2% vs 74.5%–83.1%). If "partly" also counts as supported, the false-support rate is 19.3% for the agent and 20.3% for the whole abstract. Model gpt-6-luna, code version `1ca8afde0a0b`, all numbers in `numbers.json`.

```
HK_RELAY_TOKEN=... node eval/run.mjs <scifact_dir>   # resumable
node eval/score.mjs                                  # writes numbers.json
```

## Give a paper an agent

```
node kit/agentify-paper.mjs PMC10057489 --out out --url https://you.github.io/papers/
```

Only open-access papers with a Creative Commons licence are agentified. The live paper agents are the papers in `papers.txt`, built with this command and deployed as static files to Netlify. `.github/workflows/paper-agents.yml` runs the same command for GitHub Pages.

## Run locally

```
node scripts/build-site.mjs          # copies shared code and the runtime into site/, builds the network
npx serve site                       # any static server
```

On the live site the page pays for a small model through a rate-limited route (`deploy/default.conf.template`), so a visitor needs no key; run locally, set your own key in the agent panel. The page opens with recorded runs made through the same pipeline, and "Ask this paper live" repeats any check in your browser.

## Limits

- Paper agents are unofficial: they are generated from open-access texts, not run by the papers' authors.
- Orange is not "wrong". It means the agent found no sentence in the cited paper that states the claim. On SciFact the agent marks 37.0% of expert-labelled supports as not fully supported (most of them "partly").
- When a cited paper's full text is not open, the library agent reads its abstract. A quote found there still counts, and the page says it came from the abstract. Not finding the claim in an abstract is shown as "Can't check", never orange.
- Checks run one reference at a time. "Check all" runs every unchecked one in a row (one "Always allow" covers them). Each takes about 10 s with a paper's own agent and up to 2 minutes with the library agent (Europe PMC is slow). Live results stay in your browser across reloads.
- Each request carries the sentence before the claim, for context, and says when the claim cites several papers at once. A paper cited for one part of a split citation ("…respectively") is still only "partly".
- A quote proves the paper says something, not that the agent judged it right. The agent can call a claim "partly" while its own WHY says the key part is not there; open "Exact request and answer" to see its reasoning. On SciFact, counting "partly" as supported raises false support to 19.3%.
- The example's headline is the tool's reading, not a verdict on the review's authors: many checks read only an abstract (the page counts them), and the agent under-calls support (above).
- In the SciFact run the quote check rejected no answer: every quote the agent gave was in the text. Here it is a guarantee that each green has a real quote, not a filter that changed the score.
- The site's paid route runs gpt-6-luna. With your own key, you pick the model in settings.
- Verdicts can change between runs: the model is sampled. In the example, citation 9 is red in the recorded run and came back "partly" when judges re-ran it live. Re-run any citation to see.
- Paper agents search the paper's body text; tables are not included yet, so a claim that rests on a table number can come back "partly".
- References are matched to papers by the IDs in the reference list. When an ID is missing, the page takes Europe PMC's match only if the titles agree.

## Data and licences

- Paper texts: Europe PMC open-access subset, each under its own Creative Commons licence (shown on every paper page).
- SciFact: Wadden et al. 2020, AllenAI, CC BY-NC 2.0.
- Demo video: narration and music generated with ElevenLabs; the hello clip is Touko.
- Code: MIT. `vendor/agentify-website`: Apache 2.0, from cognizant-ai-labs/agentic-web.
