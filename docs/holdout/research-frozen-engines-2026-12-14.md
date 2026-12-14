# Methods from published research, tested on first runs (14 December 2026)

## The question

Do methods from published work on document structure raise the accuracy of a first run on an IPO the engine has never seen?

## How it was measured

- **Test bed.** Three rounds of new IPOs were each read once by the engine as it stood before that round's answer keys were added:
  - round D (Foodlink, Mahanadi Coalfields, Watrana) with `3bccf46`;
  - round E (Matangi, Swara, A J Packaging) with `dd6801f`;
  - round F (FIBE, Lalbaba, Atomberg) with `fb68133`.

  Each engine ran in a git worktree of its own commit, on the parse cache of its own parser version, and was scored with today's answer keys. Run unchanged, the three engines give exactly the saved first-run scores:
  - round D: 124 of 219;
  - round E: 129 of 223;
  - round F: 166 of 201;
  - all nine IPOs: 419 of 643 (65.2%), 8 values wrong while presented as reliable.
- **One switch per method.** Each method is one module, added to all three engines in the same way and switched on by an environment variable. A method is counted as helping only where the score moves with the switch.
- **Today's engine.** Each method was also run on today's engine (`0d45b0d`): the 12 held-out IPOs (858 values) and Tonbo (`npm run eval`). This shows whether the method costs anything on the cases already handled.
- **Engine alone.** Every number here is the engine alone: no language model, no review.

**What this test cannot show.** Both methods target failures that were already known from section 8 of `docs/EVALUATION.md` (Watrana's contents page, Matangi's page numbers), and that knowledge guided the choice of methods. The methods themselves contain nothing from any case: a standard chapter list and a numbering rule. Still, the gains below are an upper estimate. The blind test is the next round of new IPOs: it will be run with and without the two methods.

## Method 1: chapter headings matched to the standard chapter list

- **Sources.** Rule-based interpretation with approximate (fuzzy) and regular-expression matching of labels (Flexible Table Recognition and Semantic Interpretation System, arXiv 2105.11879). Labels normalised before they are compared (EntiTables, arXiv 1708.08721). A canonical vocabulary that varied wordings are mapped to (arXiv 2604.05966).
- **What it does.**
  - The vocabulary is the list of chapters that SEBI's ICDR Regulations 2018 set for an offer document, in its "Offer" and "Issue" forms.
  - A heading is compared with the list after case, punctuation, small words and plural endings are set aside. It takes a standard title only when it is a unique best match, at 0.88 similarity or more.
  - Section lines are written in one form: "SECTION - III INTRODUCTION" and "Section 3 – Introduction" both become "SECTION III: INTRODUCTION".
  - The vocabulary of the test also held the heading of the contents page, so "Table of Content" was read as "Table of Contents".
  - A line that ends in a stop, starts in lower case, or is much shorter than the title ("Subsidiaries", "Offer.") is not treated as a heading.

## Method 2: printed page numbers found as a sequence

- **Source.** Déjean and Meunier, "Versatile page numbering analysis", Document Recognition and Retrieval XV, SPIE 6815 (2008). Header and footer zones are found from tokens repeated at similar positions on contiguous pages (Déjean and Meunier, 2006).
- **What it does.**
  - It needs no list of printed forms. Among the whole numbers in the first and last three lines of each page, it finds runs of at least 5 pages where the number minus the page's position stays the same; a run may have gaps of up to 3 pages.
  - Only pages with no printed number from the engine's own reader are filled.

## Results

Correct values, engine alone, first-run simulation:

| IPO (round) | Gold values | Frozen engine | Method 1 | Method 2 | Both |
|---|---|---|---|---|---|
| Foodlink (D) | 71 | 62 | 62 | 62 | 62 |
| Mahanadi Coalfields (D) | 76 | 45 | 45 | 45 | 45 |
| Watrana (D) | 72 | 17 | 46 | 17 | 46 |
| Matangi (E) | 75 | 19 | 19 | 51 | 51 |
| Swara (E) | 71 | 69 | 69 | 69 | 69 |
| A J Packaging (E) | 77 | 41 | 41 | 41 | 41 |
| FIBE (F) | 66 | 59 | 59 | 59 | 59 |
| Lalbaba (F) | 70 | 47 | 47 | 47 | 47 |
| Atomberg (F) | 65 | 60 | 60 | 60 | 60 |
| **All nine** | **643** | **419 (65.2%)** | **448 (69.7%)** | **451 (70.1%)** | **480 (74.6%)** |
| Wrong while presented as reliable | | 8 | 8 | 9 | 9 |

### What moved

- **Watrana (method 1).**
  - Its contents page is headed "Table of Content", and its sections are titled "SECTION - III INTRODUCTION". No chapter was found, so the readers that look inside a chapter found nothing.
  - With method 1 the contents list is read, and 29 more values are right. The gains are the statements, the KPIs, the net asset value and the shares before the offer.
  - A later run with one part of method 1 at a time showed that all 29 come from reading "Table of Content" as "Table of Contents". The round D engine knew only the plural; today's engine has read both since the fixes after round D. With only the chapter titles matched, Watrana stays at 17 (see "What was built" below).
- **Matangi (method 2).**
  - Its pages are numbered "Page | 92", a form the engine did not know. No printed page was mapped, so the contents list could not be placed.
  - With method 2, 520 of its pages get their number and 32 more values are right.
  - One value became wrong: total equity for the year to March 2026. The old engine read "total equity and liabilities" as total equity. That is a defect of the round E engine, fixed after round E's first run. The method only let the reader reach that table.
- **Rounds F, Foodlink, Mahanadi Coalfields, Swara and A J Packaging.** No change. Their first-run misses came from table layouts, wordings of values and scans (section 8), not from headings or page numbers.

### Cost on today's engine

Today's engine with both methods:

- the 12 held-out IPOs: 853 of 858, unchanged;
- Tonbo: 102 of 102, calculations 24 of 24, issuer figures 44 of 44, traceability 100% of 323 values, policy 26 of 26, sections 93.8%, all unchanged.

Today's engine already has the specific fixes made after rounds D and E. The two methods cover the same failures in a general way, so on a new IPO they matter only when its wording or numbering differs from the forms in those fixes.

## What was built (14 December)

Both methods were then built into the engine as general code, with tests on made-up pages (`tests/structureMethods.test.ts`):

- `src/engine/pdf/pageSequence.ts`: method 2, with the same rule and limits as tested. `assignSections` runs it before the printed-page index is made.
- `src/engine/pdf/standardChapters.ts`: the chapter-title part of method 1. A reader that asks for a chapter also accepts a heading whose wording is close to the standard title ("Summary of Offer Document" for "Summary of the Offer Document"), and such a heading also starts a chapter when the chapters are worked out from page headings. The contents-page heading is not in it, because today's engine already reads "Table of Content". The section-line rewrite is not in it either: today's engine already reads section lines with or without a dash ("SECTION - III", "SECTION III -").

The same frozen engines, with what was built:

| Round | Frozen engine | Method 2 as built | Method 1, chapter titles only |
|---|---|---|---|
| D (of 219) | 124 | 124 | 124 |
| E (of 223) | 129 | 161 | 129 |
| F (of 201) | 166 | 166 | 166 |
| All nine (of 643) | 419 (65.2%) | 451 (70.1%) | 419 (65.2%) |
| Wrong while presented as reliable | 8 | 9 | 8 |

- Method 2 as built gives exactly the numbers of the test: Matangi 19 to 51, nothing else moves.
- The chapter-title match changes no score on the nine first runs. It is kept because it costs nothing on the cases already handled and covers a wording that none of them used; the next round will show whether it helps.

Today's engine with both, through the accuracy gate:

- the 12 held-out IPOs: 853 of 858, 0 wrong while presented as reliable, unchanged;
- their six output files: the same text, apart from the times printed in them;
- Tonbo: 102 of 102 and every other target unchanged;
- the Tonbo reference case gains printed page numbers on two documents, and every one was checked against the page: the synthetic investment policy ("Page 3 of 6" at the end of a longer footer line) and the Kannada price band advertisement (newspaper pages 10 to 15);
- with the reader of worded page numbers switched off, Matangi's page numbers are all found again by method 2 and its chapters and readings are the same (`tests/sectionRoutes.test.ts`).

## Methods from the same reading that were not tested here, and why

- **A model reading the pages to fill the gaps, with checks on its answer** (chain-of-verification, Dhuliawala et al., ACL Findings 2024; repeated sampling to rank readings for review, FINSTRUCT, University of Essex):
  - this is WP3 and WP4;
  - a live measurement needs an API key and is pending;
  - one study of financial documents found that repeated sampling was no stronger than a single model call, at many times the cost (arXiv 2609.20110).
- **Truth discovery across sources** (Li et al., "A Survey on Truth Discovery", SIGKDD Explorations 2016). It weighs sources by their estimated reliability and picks a value. Rule 3 of this project forbids choosing silently between disagreeing sources, so it can only be shown to the reviewer as a suggestion, and it does not change the engine's score.
- **Arithmetic identities as checks** (neurosymbolic extraction, arXiv 2512.09666; column sums in fiscal documents, arXiv 2511.10659). These become WP4's plausibility rules, and they will be measured on the same frozen engines: how many of the 8 first-run wrong values they flag, and how many right values they flag by mistake.
- **Header-to-column alignment by position** (table structure recognition from text gaps, SN Computer Science 2022). This is the candidate for round F's largest class of misses: Lalbaba's balance sheet and KPI headings, 13 values. It is not built yet.

The earlier methods of 13 December (server OCR, a second OCR reading, chapters from page headings, fused page search) changed nothing on round F's first run (`docs/EVALUATION.md`, section 12).

## Reproducing

1. Make worktrees of `3bccf46`, `dd6801f` and `fb68133` that link this repository's `node_modules`, `.cache` and `data/sources`.
2. Copy round F's answer keys and case files into the worktree of `fb68133`.
3. Add the two modules and the switch to each engine's `src/cli/loadCase.ts`, just before the sections are worked out from a cached parse.
4. Run `npx tsx src/cli/holdout.ts --case …` for each round, with and without `VERIIPO_M1=1` and `VERIIPO_M2=1`.
5. For the parts of method 1 one at a time, the test module took two more switches: one that turned off the section-line rewrite and the contents heading, and one that turned off the contents heading only.
