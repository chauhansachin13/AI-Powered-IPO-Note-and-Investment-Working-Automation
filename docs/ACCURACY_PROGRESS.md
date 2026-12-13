# Accuracy work before the finale: progress

The work packages are in `docs/accuracy-kit/MASTER_PROMPT.md` (kept beside the repository, not in git). A new session reads this file first and continues with the first package that is not done.

Cost limit for live language model runs: **US$15 a run**. A live run needs `ANTHROPIC_API_KEY`; without it the stand-in API from the tests is used and the live figure is marked pending.

## Status

| Package | What | Status | Notes |
|---|---|---|---|
| WP0 | Rules, gate, baseline, this file | done (13 Dec) | Gate passes; baseline in `docs/accuracy-baseline.json` |
| WP1 | A section map that cannot fail silently | done (13 Dec) | Bookmarks as a third route, one map from the three routes with the route kept for each chapter, a reader whose chapter is missing reads under a heading of that name or searches the whole document at low confidence, one "Section not found" exception for each such chapter, Document health on Overview and in the holdout report. Numbers under "WP1" below |
| WP2 | Second readers on SEBI's summary tables | todo | |
| WP3 | Fill the gaps with checked AI readings | todo | Page search for the lookup is already fused from three searches (`fb68133`) |
| WP4 | A second reading of single-source critical values | todo | Item 4 (verified precision in the holdout report) is done in `abcef5a` |
| WP5 | A complete IC note on any IPO | todo | Since `abcef5a` a document's own statement that something does not exist (no promoter, no listed peers) fills its fields as not applicable |
| WP6 | A policy reader for a policy we did not write | todo | |
| WP7 | A review queue cleared in 15 minutes | todo | |
| WP8 | Read scanned pages twice | todo | Measured on 13 Dec (section 12 of EVALUATION.md, to be written): sparse mode for whole pages lowers the held-out score, binarisation and larger renders read fewer figures; a second reading of rupee amounts and optional cloud OCR are in place |
| WP9 | New first-run rounds | waiting for people | Round F (three Mainboard IPOs of 13 Dec) was run on a frozen engine: first run 166/201, after fixes 200/201. Its answer keys were written by one reader and not checked by a second. People still choose and key the next round; checklist to be written |
| WP10 | The bank's data package | waiting for people | `data/package/` does not exist |
| WP11 | Measured time saving | todo | Needs people for the timed trial |
| WP12 | Compare versions | todo | |
| WP13 | Ready for the live test | todo | |

## Baseline (13 Dec 2026, commit `abcef5a` plus the kit)

Measured by `node scripts/accuracy-gate.mjs`: type check, 309 tests, `npm run eval`, `npm run holdout` on twelve cases.

Tonbo (reference case): gold values 102/102; calculations 24/24; issuer figures 44/44; traceability 100% (323 values); policy outcomes 26/26; note sections 93.8%; productivity estimate 88.1%.

| Held-out case | Gold values right | Wrong while reliable | Note sections | Calculations | Critical fields missing |
|---|---|---|---|---|---|
| ajpack | 77/77 | 0 | 86.7% | 94 | 6 |
| atomberg | 65/65 | 0 | 87.5% | 73 | 4 |
| crystal | 78/79 | 0 | 87.5% | 126 | 3 |
| eaaa | 68/68 | 0 | 81.3% | 121 | 4 |
| fibe | 66/66 | 0 | 93.8% | 111 | 1 |
| foodlink | 71/71 | 0 | 81.3% | 86 | 3 |
| lalbaba | 69/70 | 0 | 93.8% | 101 | 1 |
| mahacoal | 75/76 | 0 | 81.3% | 116 | 7 |
| matangi | 75/75 | 0 | 68.8% | 79 | 7 |
| maxwell | 68/68 | 0 | 80.0% | 118 | 7 |
| swara | 71/71 | 0 | 87.5% | 97 | 3 |
| watrana | 71/72 | 0 | 73.3% | 82 | 8 |
| all twelve | 854/858 (99.5%) | 0 | | | |

These are after-fix figures on development data. The estimate for an IPO never seen is the first run: 56.6% (round D), 57.8% (round E), 82.6% (round F, 166/201, 1 wrong while presented as reliable).

## WP1: a section map that cannot fail silently (13 Dec 2026)

Measured by `node scripts/accuracy-gate.mjs` before (the baseline above) and after.

| What | Before | After |
|---|---|---|
| Tests | 309 | 380 |
| Twelve held-out cases, gold values right | 854/858 (99.5%), 0 wrong while reliable | 854/858 (99.5%), 0 wrong while reliable |
| matangi: note sections, critical fields missing | 68.8%, 7 | 75.0%, 6 |
| maxwell: note sections, calculations, critical fields missing | 80.0%, 118, 7 | 86.7%, 119, 5 |
| Every other figure of the gate (Tonbo and the other ten cases) | | unchanged |

The two cases improved because the readers now accept more wordings of a chapter title ("Risk Factor", "Business Overview", "Summary of Financial Statements", "Restated Consolidated Summary Statements"); their chapters were in the map before but the readers did not go to them.

What the package asked to be shown:

- **With the "Page | 92" rule switched off, Matangi still finds its sections.** No page of it then has a page number, the contents list cannot be followed, and the map comes from the page headings: 42 of its 43 chapters on the same page (the 43rd is the one whose page does not carry its title), and the readers read the same 373 values at the same confidence. Test: `tests/sectionRoutes.test.ts`.
- **Watrana with its contents page removed still finds its sections.** From the bookmarks of the file: 41 of 42 chapters on the same page (the 42nd is the one whose page does not carry its title). Without bookmarks as well, from the page headings: 40 of 42, every chapter the readers go to among them. The readers read the same 334 values at the same confidence both ways. Same test file.
- **The gate passes.**

How much now rests on the chapter map, measured with the map switched off altogether (`VERIIPO_SECTIONS=none npm run holdout`, so that every reader has to find its chapter by a heading in the body or search the whole document). "Before" is the engine of commit `f8051ca`.

| Chapter map switched off | Before | After |
|---|---|---|
| Twelve held-out cases, gold values right | 374/858 (43.6%) | 852/858 (99.3%) |
| of them presented as reliable (all right) | 360 | 359 |
| flagged low-confidence and right | 14 | 493 |
| wrong, in any status | 0 | 0 |
| reported as a gap | 484 | 6 |
| Tonbo, gold values right | 59/102 (57.8%), 43 gaps | 102/102 (59 presented as reliable, 43 flagged low-confidence) |
| Chapters the readers ask for, found by a heading in the body (13 documents) | none looked for | 170 of 170 |

These thirteen documents are development data: the fallback was written with them at hand, so this is an after-fix figure, not an estimate for a document never seen.

What "low-confidence" means for a value read without its chapter:

- Its confidence is capped at 0.6, under the low-confidence line of 0.75.
- It is presented as reliable only when a reading made where it belongs (in a chapter that was found, or in another document) states the same value. A second reading made the same way does not confirm it. A passed arithmetic check does not confirm it (figures that add up say nothing about where they were read), though the passed check is still noted. A field whose readings are not compared with each other (free text, tables) is not confirmed by the presence of another reading.
- Where it disagrees with a reading of the same or higher authority made in its own chapter, it is set aside by name: shown with the field and quoted in the "Section not found" exception, never dropped.
- A sentence found that way never makes a field "not applicable" (the "no listed peers" statement counts only in its chapter).

On the thirteen cases as they are read normally, two chapters are reported as "Section not found", both read from the pages under a heading of that name: Watrana's capitalisation statement (not in its contents list; one value read, flagged low-confidence) and A J Packaging's summary of contingent liabilities (nothing read). The first exposed a reader fault that had been hidden: where the statement prints "Total debts" and, under it, the ratio "Total debt / shareholders funds", the ratio row was read as the total borrowings. A ratio row (one caption over another, or a row labelled as a ratio or in times) is no longer read as an amount; test with made-up pages in `tests/tables.test.ts`.

Review by a second reader (a fresh session that did not write the code, as the kit asks). It found no blocker and six things to fix, all fixed before the commit, each with a test:

1. A value read without its chapter could still show as reliable (two such readings on two pages, a passed arithmetic check, or a field whose readings are not compared). Now as described above.
2. The definitions chapter was not found by its usual heading ("DEFINITIONS AND ABBREVIATIONS").
3. The search for a heading took the first matching line anywhere: a box on the cover headed "THE ISSUE", or the title of one statement inside the summary chapter. It now leaves out the cover and the contents list, tries the top of each page before any line further down, and the pattern for the chapter of restated statements no longer matches the title of a single statement.
4. Of two bookmarks with the same title the first was taken; now the one whose page starts with the title.
5. Two reader patterns shared one name, so the first to run fixed the pages for both; every pattern now has a name of its own (tested).
6. A sentence found in a whole-document search could mark the peer comparison "not applicable"; now it leaves a gap to check.

It also corrected this file: the test count, the sentence on when such a value counts as reliable, and the claim about which tests fail on the old code.

Tests and the old code, as run:

- `tests/sectionMap.test.ts` has 64 tests. It does not load on the engine of the baseline commit as written (it imports modules that engine does not have). The reviewer ran the 50 tests it then had with those imports stubbed: 45 failed and 5 passed, the 5 being guards.
- The 15 tests added after the review were run against a copy of the code as it stood before the review fixes: 12 fail there (one for each fix, the ratio-row test in `tests/tables.test.ts` among them) and 3 pass (guards).
- `tests/sectionRoutes.test.ts` (6 tests on two real documents): 5 fail on the old engine. Two of the Matangi tests fail there only because they use an option and a field the old engine does not have, and "reads the same values" passes on the old engine: the old headings route was not run against the real check, so these tests show that the routes work now, not that they did not work before.

Not done here, and why:

- The statements reader, when its chapter has no heading anywhere in the document, searches only the opening pages it would read of a chapter; a search for the statements by their own titles is left for WP2, which gives the statements a second reader.
- No test covers the re-reading of chapters from a cached parse (`src/cli/loadCase.ts`): the two real-document tests go through the cache, but nothing compares a cached read with a fresh one.

## Log

- **13 Dec 2026.** WP0. Kit copied in; rules, Stop hook and the `data/package/` ignore entry set up; the gate ran without any change to its parsing and passed on the first run; baseline recorded. Nothing failed before any code change.
- **13 Dec 2026.** WP1 done. Bookmarks read from the file (`readOutline`), one chapter map from the contents list, bookmarks and page headings with the route kept on each chapter, a fallback for a reader whose chapter is not in the map (heading in the body, else the whole document, confidence capped at 0.6), a "Section not found" exception, Document health on Overview and in the holdout report, more wordings of chapter titles accepted, and a reader fault on capitalisation statements fixed. A second reader reviewed the diff: no blocker, six things to fix, all fixed with tests before the commit (listed under "WP1" above). Gate passed with 380 tests; baseline updated with `--update-baseline` (matangi and maxwell improved, nothing lower).
