# CITEINTEGRITY test run (single run, 2026-12-06, after the pre-registration addendum)

606 real citation contexts from PMC papers, 20 cited open-access papers, labels by the dataset's expert annotators (Sarol et al., Bioinformatics 2024; MIT). Numbers below are in numbers.json ("citeintegrity"), from `node eval/ci/score.mjs --write`.

| | precision | recall | F1 [95% CI] | false alarm on backed |
|---|---|---|---|---|
| Shipped check: the paper's own agent, 3 answers, majority (agent3v3) | 0.545 | 0.802 (73 of 91) | 0.649 [0.582, 0.715] | 0.158 (61 of 386) |
| One answer of that agent (agent3v1) | 0.529 | 0.802 | 0.638 [0.580, 0.716] | 0.168 |
| Baseline: same model, whole paper in one prompt, one answer (full2) | 0.508 | 0.736 | 0.601 [0.542, 0.655] | 0.168 |

- Primary comparison (pre-registered): agent3v3 minus full2 F1 = +0.050, paired 95% CI [-0.007, 0.103]. The interval includes 0, so this is NOT a significant win over the baseline. What the agent design gives is the same accuracy with a checkable quote behind every verdict, answered by the paper's own site.
- Caught by kind: IRRELEVANT 49/50, NOT_SUBSTANTIATE 19/29, CONTRADICT 5/12. Minor errors (oversimplify, misquote, etiquette) flagged 30/129: the check is not built for them.
- The 3 answers agree on backed / not backed for 550 of 605 citations (90.9%).
- 1 of 606 was refused by the model provider's biology filter on every attempt; scored as not flagged (a miss).
- Context, not comparable: the paper's own baselines group minor errors with major ones (GPT-4 in-context NOT_ACCURATE F1 0.09; fine-tuned MultiVerS 0.43).
