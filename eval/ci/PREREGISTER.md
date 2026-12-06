# CITEINTEGRITY evaluation: pre-registered before the first run (2026-12-06)

Data: CITEINTEGRITY test split (Sarol et al., Bioinformatics 2024, PMC11231046; MIT licence): 606 real citation contexts from PMC papers, each against one of 20 open-access cited papers, labelled by the dataset's expert annotators. We did not make or change any label.

## Primary question
Does the check flag citations whose cited paper does not back them at all?
- Positive (major error, as the paper groups them in its Table 1): CONTRADICT, NOT_SUBSTANTIATE, IRRELEVANT (91 contexts).
- Negative (backed): ACCURATE, INDIRECT, INDIRECT_NOT_REVIEW (the paper maps INDIRECT to ACCURATE) (386 contexts).
- Not in the primary metric (minor errors, reported separately): OVERSIMPLIFY, MISQUOTE, ETIQUETTE (129 contexts).
- A check "flags" a citation when its final label (after the code quote check) is not_found (does not say, or a verdict whose quote was not found) or contradicted. supported and partial count as backed.
- Primary metric: F1 of the flag on positives vs negatives; also precision, recall, and the false-alarm rate on ACCURATE. 95% intervals by bootstrap over contexts (2,000 resamples, seed 7); the difference between two conditions is significant when the paired bootstrap interval of the F1 difference excludes 0.

## Conditions (same model, same request text, same answer format, same code quote check)
- full: the cited paper's whole text (all sections) in one prompt. The strongest fair baseline.
- agent: the paper's own agent as shipped (passage search over its text, quote, code check).
- Later versions of the agent are added as new conditions; every condition runs on the same 606 contexts.

## Published numbers on the same test set (context only; different label grouping)
Sarol et al. Table 6: fine-tuned MultiVerS micro-F1 0.59, macro-F1 0.52, NOT_ACCURATE F1 0.43; GPT-4 in-context micro-F1 0.65, macro-F1 0.45, NOT_ACCURATE F1 0.09. Their NOT_ACCURATE also includes the minor errors.
