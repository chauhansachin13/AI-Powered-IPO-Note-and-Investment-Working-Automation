# Accuracy work before the finale: progress

The work packages are in `docs/accuracy-kit/MASTER_PROMPT.md` (kept beside the repository, not in git). A new session reads this file first and continues with the first package that is not done.

Cost limit for live language model runs: **US$15 a run**. A live run needs `ANTHROPIC_API_KEY`; without it the stand-in API from the tests is used and the live figure is marked pending.

## Status

| Package | What | Status | Notes |
|---|---|---|---|
| WP0 | Rules, gate, baseline, this file | done (13 Dec) | Gate passes; baseline in `docs/accuracy-baseline.json` |
| WP1 | A section map that cannot fail silently | done (13 Dec) | Bookmarks as a third route, one map from the three routes with the route kept for each chapter, a reader whose chapter is missing reads under a heading of that name or searches the whole document at low confidence, one "Section not found" exception for each such chapter, Document health on Overview and in the holdout report. Numbers under "WP1" below |
| WP2 | Second readers on SEBI's summary tables | done (14 Dec) | A reader of the summary tables apart from the statement readers; the abridged prospectus is read (751 second readings), the accounting ratios (110) and the shareholding total (6). Thirteen cases: 955 of 960, 0 wrong, 1 disagreement left to a person (Matangi, deliberate). Fallback test without the statement readers: 397 of 581 gold values of the four kinds (319 before) |
| WP3 | Fill the gaps with checked AI readings | done (14 Dec), live numbers pending (no API key) | Page search for the lookup is already fused from three searches (`fb68133`) |
| WP4 | A second reading of single-source critical values | done except the live run: part 1, the plausibility rules (14 Dec); part 2, the blind second AI reading, steps 8 to 12 (14 Dec, stand-in numbers in section "WP4 part 2"); step 13, the live run, waits for a key and the owner's yes | Item 4 (verified precision in the holdout report) is done in `abcef5a` |
| WP5 | A complete IC note on any IPO | done (14 Dec) | Lowest case 94.4% of note sections by the gate's count, which counts the industry proposal before a person confirms it (one click); without it four cases are at 88.9%, all for want of a printed credit rating or outlook. The findings of three independent reviews are fixed. Section "WP5" below |
| WP6 | A policy reader for a policy we did not write | todo | |
| WP7 | A review queue cleared in 15 minutes | todo | |
| WP8 | Read scanned pages twice | todo | Measured on 13 Dec (section 12 of EVALUATION.md, to be written): sparse mode for whole pages lowers the held-out score, binarisation and larger renders read fewer figures; a second reading of rupee amounts and optional cloud OCR are in place |
| WP9 | New first-run rounds | waiting for people | Round F (three Mainboard IPOs of 13 Dec) was run on a frozen engine: first run 166/201, after fixes 200/201. Its answer keys were written by one reader and not checked by a second. People still choose and key the next round. The checklist for rounds G and H (`docs/accuracy-kit/NEW_ROUND_CHECKLIST.md`, kept on this machine) and `scripts/gold-template.ts` are ready (14 Dec): the script writes an empty answer key into `data/gold-drafts/` (kept out of git) and checks a filled one; it refuses any path into `data/gold/` |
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

## WP2: second readers on SEBI's summary tables (14 Dec 2026)

What was built:

- **A reader of the summary tables** (`src/engine/extract/summaryTables.ts`), kept apart from the statement readers so that the two fail in different ways. It does not ask which statement a table is. A row is known by its whole label (21 rules: share capital, revenue, total income, profit before and after tax, basic and diluted EPS, net asset value per share, return on net worth, total equity, total assets, the three cash-flow totals, EBITDA and its margin, PAT margin, gross profit and margin, RoE, RoCE); a label that says more than the measure ("Adjusted EBITDA", "Revenue from operations (from India)", "Return on average net worth") matches nothing. The period of each column has to be settled twice: by the periods the sentence above the table names, in order (or else by each column's own heading), and by the year printed over the column. A table is not read when its columns cannot be settled that way, when it is introduced as a comparison with other companies, or when it prints fewer than three of the rows. A part-year column that could not run from 1 April is not read. An amount needs its unit, a percentage is read only where the row or the figure says it is one, and where the pages give two different figures for one measure and period neither is used and a note says so. A table carried on to the next page, or set apart further down the page, takes the columns and the unit of its first part.
- **Where it reads**: the abridged prospectus (which was registered and not read before), the accounting ratios of "Other Financial Information" (EPS and return on net worth; its net asset value and EBITDA were read already), and "Summary of the Offer Document" where the chapter map has that chapter (none of the thirteen prospectuses has it; the reader says nothing where it is absent). A fourth second reading comes from the row that closes the shareholding pattern, for the shares before the offer; it is taken only where the figure stands whole.
- **What agreement means** (`src/engine/resolve/reconcile.ts`): the same figure in the prospectus and in the abridged prospectus makes the field validated, marked as internal consistency (the issuer saying it twice), with both pages in the note. Two documents of one kind (the draft and the final prospectus, two copies of an advertisement) do not confirm each other. Neither do two readings made by the summary-table reader, in one document or across two: it knows a row by its label, so the same table printed twice is misread the same way. Such a field stays single-source, with a note that says so (each reading carries the mark `reader: 'summary-table'`). Different figures are a conflict for a person, with the prospectus's figure proposed. The reports now say how many validated values are confirmed by sources that do not depend on each other: the old wording, "validated by two independent sources", counted internal consistency and cross-checks as well.
- **Two rows of the prescribed summary are left unread on purpose**, because an issuer defines them its own way: "Net worth" (not total equity) and "Total borrowings" (see "Found in the documents" below).
- **General fixes found on the way**: a heading line with a month of any name or a length ("July 31, 2026" or "three months" beside the years of the other columns) is a heading and no longer a row of figures (`isYearHeaderLine`); a heading whose year stands after a footnote mark ("June 30, * 2026") or whose day is printed against the month ("June30, 2026") is dated correctly (`periodFromHeader`).
- **A reported total that equals one of its parts** is now raised with the part it equals and the part left out of it (`src/engine/calc/metrics.ts`). This one is outside the package's list: it came out of the Tonbo borrowings figure below, it is general, and it changes no value and no check.
- **The fallback test**: `VERIIPO_STATEMENTS=off` switches the statement readers off for a run of the holdout report, which then says so in its title and first paragraph. No other command reads the variable. Every holdout report now has a table by kind of field.

Numbers, before (commit `56dde9c`) and after, measured with `npx tsx src/cli/holdout.ts --case <the thirteen cases>` on the parse cache:

| Measure | Before | After |
|---|---|---|
| Gold values right, thirteen cases, engine alone, after fixes | 956 of 960 | 955 of 960 |
| Wrong while presented as reliable | 0 | 0 |
| Left to a person as a disagreement | 0 | 1 |
| Missing | 4 | 4 |
| Gate: twelve held-out cases | 854 of 858 | 853 of 858 |
| Tonbo: gold values, calculations, issuer figures, policy outcomes | 102/102, 24/24, 44/44, 26/26 | the same |
| Tests | 380 | 418 |

Status of every catalogue field of the four kinds over the thirteen cases (not only the gold values):

| Kind | Validated before → after | Single-source before → after | Conflict before → after | Missing before → after |
|---|---|---|---|---|
| Financial statements | 1765 → 1827 | 378 → 319 | 5 → 6 | 247 → 243 |
| Key performance indicators | 0 → 202 | 271 → 69 | 0 → 0 | 367 → 367 |
| Valuation ratios | 72 → 132 | 142 → 89 | 0 → 1 | 25 → 17 |
| Capital structure | 42 → 42 | 18 → 18 | 0 → 0 | 23 → 23 |

326 fields went from single-source to validated, 13 fields that were missing now have a value (each one checked on its page), 2 went from validated to conflict, and no field changed its value except one that had been filed under the wrong period. Readings added: 751 from the thirteen abridged prospectuses, 110 from the accounting ratios of eleven prospectuses, 6 share counts from shareholding patterns, 0 from "Summary of the Offer Document". Almost all of the new validations are internal consistency: in the reference case 247 fields are validated, 26 of them by sources that do not depend on each other. Validated fields per case, with the independent ones in brackets: tonbo 247 (26), ajpack 176 (14), atomberg 215 (15), crystal 132 (16), eaaa 246 (17), fibe 211 (22), foodlink 196 (15), lalbaba 171 (15), mahacoal 151 (20), matangi 193 (18), maxwell 204 (12), swara 192 (15), watrana 177 (11).

**The fallback test** (statement readers switched off, thirteen cases; report: `docs/holdout/wp2-fallback-summary-readers.md`):

| Gold values recovered without the statement readers | Before | After |
|---|---|---|
| Financial statements | 93 of 353 (26.3%) | 170 of 353 (48.2%) |
| Valuation ratios | 118 of 118 | 117 of 118 |
| Key performance indicators | 64 of 66 | 66 of 66 |
| Capital structure | 44 of 44 | 44 of 44 |
| These four kinds | 319 of 581 (54.9%) | 397 of 581 (68.3%) |
| All gold values | 694 of 960 | 772 of 960 |
| Wrong while presented as reliable | 0 | 2 |

**How to read this table:** only the financial-statements row shows what the new readers add. The switch turns off the statement readers alone; the valuation, KPI and capital readers were there before and stay on, so their rows are the same as in a normal run. The "before" column was measured by the same command on commit `56dde9c` with the switch added to a copy of it; the independent reviewer re-ran the "after" column and did not re-check the "before" column.

The statement readers are switched back on: the switch is an environment variable of a single run. What the second readers still cannot give without the statements (181 gold values): profit before tax 26, total assets 24, total equity 16, cash flow from operations 12, long-term and short-term borrowings 13 each, depreciation 13, finance costs 13, cash 13, trade receivables 13, inventories 11, total income 9, cash flow from investing 4, profit after tax 1. These are lines the prescribed summary tables of these thirteen document sets do not repeat. The 2 wrong values of the fallback run are Foodlink's cash flows: its abridged prospectus prints 439.94 and (594.26) where the prospectus prints 439.93 and (594.25) on five pages. In normal use the prospectus's figure is the one used and the difference is noted as within tolerance.

**Found in the documents** (differences the second readings brought out; each checked on the pages):

- Matangi: the abridged prospectus (page 6) prints the net asset value per share for FY2026 as 55.89; the prospectus prints 60.65 on pages 134, 334, 367 and 388. The answer key has 60.65. The field is now a conflict with 60.65 proposed, which costs one gold value (75 → 74 of 75). This is the deliberate lower figure of this package, recorded in the baseline with its reason.
- Matangi: the prospectus prints diluted EPS for FY2025 as 10.99 on page 367 and as 10.79 on pages 74, 134 and 301. Now a conflict (not a gold value).
- Foodlink: the two cash-flow figures above.
- Fibe: the abridged prospectus prints two figures for the profit of FY2026 (2,908.25 under "Profit after tax" on page 7, 2,574.65 under "Profit for the period/year" on page 8). Neither is used as a second reading; a note says so.
- A J Packaging: the abridged prospectus heads a column "six months ended June 30, 2026" where the prospectus reports three months. The column is not read.
- Lalbaba: the capitalisation statement's heading "June30, 2026" was filed under FY2026 before this package. It is now filed under the three months to June 2026.
- Tonbo, the reference case: the abridged prospectus (page 7) prints total borrowings at 31 March 2024 as 810.86, which is the short-term borrowings alone; the prospectus has 152.72 of long-term borrowings besides (page 92) and gives the total as 963.58 (page 397). **This row is not read**, so the tool does not raise it. Reading it is one line, and across the thirteen cases the row agrees with long-term plus short-term borrowings in 36 of 37 periods; but on the reference case it would turn "issuer figures matched by recalculation" from 44/44 into 46/47 and fail two assertions of `tests/case.test.ts`, and a check is not to be loosened without people deciding it. **For people to decide:** read the row and pin this one figure as a known printed difference, or leave it unread.

**Independent review** (a fresh reviewer that did not write the code read the whole change against the rules, ran the tests on the old code and re-ran the numbers). It reproduced the normal run (955 of 960, 0 wrong), the fallback run (397 of 581, 2 wrong), the test count and the Matangi difference on the page, found no weakened check and no case-specific code in the engine, and found two blockers and seven smaller faults. Each is fixed, with a test on a made-up page that fails when the fix is switched off:

| Found | Fix |
|---|---|
| Blocker: the new test file held real figures (a Matangi EBITDA row with its label, Matangi's return on net worth, Tonbo's borrowings) although it says every figure is made up | Replaced. A check then compared every figure of the test file, at the usual scales, with every value the thirteen cases read and with their answer keys: only "100.00", the percentage of a total row, coincides |
| Blocker: any bracket in capitals was dropped as a short name, so "Revenue from operations (USA)" or "EBITDA (TTM)" was read as the whole measure | A bracket is dropped only where its letters are the first letters of the words before it ("Profit after tax (PAT)"), or where it stands alone on its line as the end of the label above |
| The same table printed in the prospectus and in the abridged prospectus, read twice by the same reader, confirmed itself | Two readings by the summary-table reader are one reading (see "What agreement means") |
| A block lower on the page with a heading row of its own in words ("Domestic, Exports, Others, Total") was read under the periods of the table above | A block carries a table on only when nothing over its columns names a year or heads them in words |
| In the shareholding pattern, a whole figure before a later "100" (the shares under convertible securities, before "% assuming full conversion") was taken as the share count when the count itself was wrapped | The count is the figure before the first 100 per cent of the row: whole there, or a piece that spells the whole figure with the digits carried below it |
| "Basic" and "Diluted" under "Weighted average number of equity shares for computing earnings per share" were read as earnings per share | The heading has to be earnings per share as a whole, not a heading that mentions it |
| With no unit note, the unit was taken from any amount in the sentence above ("raised ₹ 25.00 crore") | A sentence gives the unit only where it states it ("₹ in lakhs", "amounts in lakhs"); otherwise the row is reported as printed without a unit and not read |
| A column headed "Year ended December 31, 2025" was filed as nine months to December | It is twelve months that do not end in March: not read, with a note |
| `VERIIPO_STATEMENTS=off` was honoured by every command that builds a case, and only the holdout report said so | Only the holdout report reads it |

On the thirteen real cases the fixes changed four fields and no value: Mahacoal's basic and diluted EPS for the two half-years went from validated back to single-source, because both of their readings (accounting ratios, page 475, and abridged prospectus, page 7) are by the summary-table reader. The note on a figure that agrees only within tolerance now says "Consistent within tolerance" (Foodlink's cash flows).

Tests: `tests/summaryTables.test.ts`, 38 tests on made-up pages (30 before the review, 8 added for its findings). The reviewer ran the first 30 against the old code (commit `56dde9c`): of the 12 that touch only modules the old engine has, 9 fail there and 3 pass. The 3 that pass are guards that hold on both: a conflict where the two documents differ, no confirmation by a second copy of the same kind of document, and nothing said where a reported total is right. The other 18 cannot run on the old code, which has no summary-table module. The 8 added after the review all fail with their fixes switched off (each fix was switched off in the working tree, the file run, and the fix restored). Whole suite: 418 tests in 15 files.

Left for the closing step: `docs/evaluation-results.md` is a generated file of 8 December that still says "212 validated by two independent sources"; it is regenerated when the final numbers are written up (`docs/EVALUATION.md` is corrected now: 247 validated, 26 of them by sources that do not depend on each other).

Not done here, and why:

- The tables of "Management's Discussion and Analysis" (results of operations, the reconciliations of EBITDA and net debt) repeat profit before tax, finance costs, depreciation, borrowings and cash. They are not in the package's list and pair each amount with a percentage column, which the column check here does not handle. They would be the next source for the 181 values above.
- The search for the statements by their own titles, left over from WP1, is still not done.
- The abridged prospectus's shareholding table is on a fully diluted basis, which is another count than the shares before the offer. It is not read.
- No rule sets aside an abridged prospectus that disagrees with the prospectus on many figures (one prepared on another basis, say): each such figure would be a conflict for a person to settle. None of the thirteen document sets shows this (2 new conflicts in all).
- A measure whose label and figures are set over more than one line (Lalbaba's abridged prospectus prints its profit after tax for two periods on one line and for the other two on the next) is read only for the figures on the label's own line.
- "Summary of the Offer Document" is read by code that no real document has exercised: none of the thirteen prospectuses has the chapter. Its test uses a made-up page.

## Log

- **13 Dec 2026.** WP0. Kit copied in; rules, Stop hook and the `data/package/` ignore entry set up; the gate ran without any change to its parsing and passed on the first run; baseline recorded. Nothing failed before any code change.
- **13 Dec 2026.** WP1 done. Bookmarks read from the file (`readOutline`), one chapter map from the contents list, bookmarks and page headings with the route kept on each chapter, a fallback for a reader whose chapter is not in the map (heading in the body, else the whole document, confidence capped at 0.6), a "Section not found" exception, Document health on Overview and in the holdout report, more wordings of chapter titles accepted, and a reader fault on capitalisation statements fixed. A second reader reviewed the diff: no blocker, six things to fix, all fixed with tests before the commit (listed under "WP1" above). Gate passed with 380 tests; baseline updated with `--update-baseline` (matangi and maxwell improved, nothing lower).
- **14 Dec 2026.** WP2 done. The summary-table reader (`summaryTables.ts`), the abridged prospectus read for the first time, second readings from the accounting ratios and the shareholding pattern, agreement between the prospectus and the abridged prospectus as internal consistency, the fallback test (`VERIIPO_STATEMENTS=off`, holdout report only). The independent review found two blockers and seven smaller faults; all fixed with tests. Gate passes with one deliberate lower figure, recorded with its reason: Matangi 74 of 75 (the abridged prospectus prints another net asset value per share than the prospectus, so the field is a disagreement for a person).
- **14 Dec 2026.** WP3 saved as work in progress at the owner's request (gate passes on the commit; review fixes partly applied) and deployed to Azure and Netlify.
- **14 Dec 2026.** Outside the work packages, at the owner's request: two methods from published work on document structure tested on the frozen engines of rounds D to F and then built in (`docs/holdout/research-frozen-engines-2026-12-14.md`). Printed page numbers found as a sequence (`pageSequence.ts`): round E's first run 129 to 161 of 223, all nine first runs 419 to 451 of 643, wrong while presented as reliable 8 to 9 (an old defect reached, fixed since). Chapter titles matched to the standard chapter list (`standardChapters.ts`): no score moves on the nine first runs. Gate passes, holdout 853/858 and Tonbo unchanged. Not part of WP3; WP3's review fixes are still uncommitted in the main checkout.
- **14 Dec 2026.** WP9, the part that needs no people: the new-round checklist (rounds G and H, six IPOs of Nov–Dec 2026, two SME issues on different boards, different lead managers, a scanned anchor letter and a Hindi or regional advertisement; one person writes each answer key, a second checks it on its page) and `scripts/gold-template.ts` with 23 tests. Gate passes, numbers unchanged. The rounds themselves wait for people.
- **14 Dec 2026.** WP3 done. Review fixes and their second review applied (every confirmed finding fixed with a test that fails on the old code; for the three findings about weak tests, the stronger tests catch the reviewers' broken versions of the code); the three stand-in reports measured again with the same scores; gate passes. Live numbers pending (no API key).
- **14 Dec 2026.** WP4 step 1: plausibility flags. A value that rests only on doubtful readings is kept, marked low-confidence, never confirmed by a cross-check and raised as one "implausible value" exception; a check can now fail values without confirming any (the two price band checks), and point its failure at some of its figures only. The holdout prints the values flagged by a rule (right and wrong), and the gate holds right values flagged to the floor (0 on every case). On the 13 cases no field, check or exception changed. Gate passes.
- **14 Dec 2026.** WP4 rule (a): the cover writes a fresh-issue count of 0 only from a fresh-issue cell that prints Nil or Not applicable (the heading may be stacked over lines, the cell may wrap), cited on that cell; otherwise it leaves the count unread with a note. No reader takes a figure from a placeholder ("[●]" and its OCR forms). A share count of 0 that no cited line of a public document prints is flagged. On the 13 cases: no guard fired, nothing flagged; the three offer-for-sale-only covers keep their 0, now cited on the printed cell. Gate passes.
- **14 Dec 2026.** WP4 rule (b): an advertisement's offer for sale row (or fresh issue row) is the offer size only when no total row is read and the advertisement names no other part above the table, by a count, a placeholder ("[●]" and its OCR forms) or an amount; a sentence saying there is no such part does not count. Otherwise the row is left unread, with a note. A part row used as the whole offer while a total line is printed is doubted (flagged for a person). An exchange circular whose fresh issue is an amount in rupees, "Rs.", "₹" or "INR", or a placeholder count, gives no total. On the 13 cases: no guard fired, nothing flagged. Gate passes.
- **14 Dec 2026.** WP4 rules (c) to (e): a new check that the P/E at the cap equals the P/E at the floor times cap / floor (within the printed rounding; a failure points at the two P/E figures only, never at the price band); offer-size bounds where the exact check cannot run for want of the employee inputs (the size cannot exceed every offer share at the price, nor fall below every share at the price less the discount; a failure points at the size only). None of the new checks, nor the two price band checks, confirms a value. On the 13 cases: the P/E check passes on 12 (atomberg has no P/E pair), the bounds pass on 7 and are not run on 2; no field, validation or exception changed. Gate passes.
- **14 Dec 2026.** WP4 rule (f): an advertisement's offer size and market capitalisation are doubted when the offer table's own heading (from the line naming Particulars, the share count or Amount down to the first row) prints a scale other than the one the amounts were converted with, as when a "(₹ in Lakhs)" heading whose rupee sign did not read leaves "in million" elsewhere to set the scale. A statement table with no unit of its own now records where its unit came from (its heading, the top of its page, or an earlier table); a unit carried from an earlier table onto a page that names another unit for its amounts ("(₹ in lakh)", "₹ crore"; not an amount such as "₹ 1 crore") doubts every figure of the table, on every path a statement figure is read by (line items, sums, section and grand totals, shareholders' funds, equity from its parts). On the 13 cases: no reading carries the doubt, no field changed. Gate passes.
- **14 Dec 2026.** WP4 rule (g): the table reader keeps each column's own heading words and reads the dates they print on its own ("March 31, 2026", "31 March 2026", "30.09.2026", "2026-09-30", "30-Sep-2026", "September 2026"; a range stands for its end). A figure is doubted when its column's heading prints dates and none is the end of the period it is filed under (the round D mahacoal miss: a six-month column filed as FY2026), or when another column filed under the same period is headed with exactly that period's end and prints a different figure while its own heading does not. The doubt reaches every statement path (line items, sums, section and grand totals, shareholders' funds, equity from its parts) and the summary tables where the column's period is the table reader's. On the 13 cases: 5,504 of 10,469 period columns on statement-like pages print a date, 8 disagree with their period, and none of those feeds a value; no reading carries the doubt, no field changed. Gate passes. Seen in passing (latent, for 6b): a heading "For three months period ended June 2026" is filed under the three months to March 2026.
- **14 Dec 2026.** WP4 step 6b: a column heading is now dated in three more forms, "2026-09-30", "30-Sep-2026" and a month and year with no day ("September 2026", "Sep 2026"; the last one printed, a range by its end, so "April 2025 to March 2026" is FY2026), only where the heading over several columns names no month itself and only for table columns (dates in running text are read as before). Before, such a column was taken as a whole year ("September 2026" as FY2026). Measured on every table of the 13 cases (31,875 columns on 7,438 pages): 52 columns on 13 pages change period, none of them in a table the engine reads values from; on statement-like pages each change is from a wrong period to the right one (matangi's "June 2026" columns were filed as FY2026; Tonbo's "For three months period ended June 2026" as the three months to March). No field changed. Gate passes.
- **14 Dec 2026.** WP4 part 1 (the plausibility rules) is finished: section "WP4 part 1" below sums up the rules, what fired on the 13 cases (nothing) and the first-run mechanisms reached (13 of 17) and not reached. Part 2, the blind second AI reading, is next.
- **14 Dec 2026.** WP4 part 2, step 8: the second reading's engine (`src/engine/ai/second.ts`). It picks every critical value on one source family (single-source, low-confidence, validated within one party's documents or by a check; never one that independent sources state, one a person set, a policy or exposure value, or a value cited on a document that is not public) whose value is printed on its cited page: a class assigned to what is printed (issue type, listing board, industry bucket; now marked in the catalogue) and a figure the engine worked out from printed parts are left out, since no page prints them. Each value is asked blind (its name, period and unit only) from its cited page, one request a page, at most 8 values; a value not found or failing a check is asked once more with the page before and after it in the same chapter. Answers go through the checks of the gap filling, then a strict comparison: the same printed figure (to the engine reading's precision; a figure printed with fewer digits is only "consistent"; the field's tolerance for different documents does not apply), the same date, the same rating grade with its sign, or the same name letter for letter. The two example figures in the find prompts are gone ("value: <the figure as printed>"). Fixed in passing (also for gap filling): a share count answered in lakhs or crores ("96.35 lakh Equity Shares") was read as 96 shares; it is now scaled, and the page must print the scale. Measured on the 13 cases (development data): the full set is 817 values, 753 on 166 text-page requests and 64 on 24 page images (read from the image in step 10); the narrow set 254. Left out: 18 classified values, 26 worked out from parts. Nothing is sent yet: the run, its record and the pipeline come in steps 9 to 11. Tests: 20 new (3 fail on the old prompts and count reading). All tests: 705 in 27 files. Gate passes, numbers unchanged.
- **14 Dec 2026.** WP4 part 2, step 9: a second-reading run is recorded as its own event ("Second AI readings recorded", by an analyst or a reviewer, not an approver), with each reading and the engine's value at the time for the audit; it moves the case version and sends an approved note back to draft. The pipeline compares the latest reading of each field with the value of every run, before the flags and the checks: an agreement confirms a single-source value (validated by a second reading, the engine's citation kept) or adds a note; a low-confidence value stays low-confidence, its exception saying that the reading agrees (an AI agreement never lifts it, so a policy rule that uses it stays as it was); a disagreement makes the field a conflict with the engine's value proposed and the AI value beside it, the AI's page and quote named only in the explanation, so the note shows "[proposed, not confirmed]" and cites no page for the unaccepted reading. A reading that found nothing or failed a check is kept and changes nothing. A person keeps the engine's value (resolve the conflict), uses the AI value (an analyst input cited on the AI's page and quote, which a value changed before recording is not), or enters another; a reviewer who reopens an accepted AI value turns that reading down for good. A reading of a document no longer in the case is ignored. Tests: 7 new (27 in the file). All tests: 712 in 27 files. Gate passes, numbers unchanged (no case has a recorded reading yet).
- **14 Dec 2026.** WP4 part 2, step 10: a value the engine read by OCR is read again from the page image: the page as rendered for OCR (2,600 pixels wide), cut into four tiles that overlap by 48 pixels, each named before it by the page's source key, kind and number (no title, version or date) and sent with "oversized_image: error", so a tile is refused rather than shrunk unseen. The model gives the value, its unit and the words printed next to it; the answer is checked for one figure (not a range), the figure in the words quoted and, for an amount, a scale. A page image gets no retry. Since an image reading has no passage to check against the page, the pipeline weighs a disagreement by the cross-checks, with every disagreeing image reading of the page put in at once (so two figures the engine misread together can add up again), counting only the equalities that may confirm a value (never the price band checks, the P/E ratio check or the size bounds): a conflict when such a check passes with the AI's value and fails with the engine's and none fails with the AI's; a note only ("not counted") when such a check backs the engine's value; otherwise an "unconfirmed" reading: no status change, a medium exception "Check this value against the page" citing only the engine's readings, and no check may confirm the value until a person decides. An accepted image value is cited on its page with the words read from the image ("read from the page image"). The stand-in API now takes a request's question from its last text block and lists its images with their labels. Tests: 9 new (36 in the file; the image tests fail on the old stand-in helper). All tests: 721 in 27 files. Gate passes, numbers unchanged.
- **14 Dec 2026.** WP4 part 2, step 11: `npm run holdout -- --ai --ai-task second` (also `gaps` or `both`, the default; `--second-set full|narrow`) scores every case a third time, with the second readings recorded and applied and nothing accepted, and reports the agreements, conflicts, consistent readings with fewer digits, and the page-image outcomes against the answer key. A live run shares one limit (US$15 by default) with gap filling, is planned and priced before anything is sent, renders each scanned page as four tiles (measured on a real page: 1,239 x 1,732 pixels, about 2,860 tokens each, below the 3,500 the estimate assumes), refuses a case over what is left of the limit, and stops on a key the service refuses. Two new stand-ins: wrong-row (for a value with no period, the nearest other figure of the same kind within three lines) and misread (the last digit of every figure read from a page image changed). The key stand-in of the second reading answers the answer key's own value exactly (with the holdout's looser match it took an accepted alternative, such as equity attributable to the owners, or a share count within the tolerance, and put 4 right values into conflict). Fixed: the strict comparison allowed for rounding a billionth of the amount, so a reading one rupee off an amount of ₹162 crore printed to the rupee counted as consistent; the allowance is now far below any printed digit (test fails on the old code). Stand-in numbers, development data (12 cases, after fixes), full set, live pending: 758 values read again (697 on text pages, 61 on page images; 403 with an answer key; a live run estimated at US$15.54 for the first requests and US$29.26 at most, so it must run in at least two groups of cases). Key stand-in: 163 agreements, all on right values (by construction), 0 conflicts, 98 values confirmed (all right), 19 consistent with fewer digits, correct 853 of 858 before and after. Wrong-row: 39 conflicts on right values (false alarms: a real figure from the wrong line of a text page passes the checks; the text path has no arithmetic gate), correct 853 then 814. Wrong-column: 83 answers turned away by the period check, 1 conflict on a right value. Misread (images): 35 compared, 0 counted, 10 backed by the checks (a note), 21 unconfirmed (an exception each, on a right value), 4 agreeing where the changed digit is below the engine's figure (the engine read "₹ 54 crore", the misread "5,400.01 lakh" still rounds to it). Found, not changed here: many readers record a precision of 0.01 for figures printed without decimals (18 of the 19 "fewer digits" are anchor prices, anchor amounts and a percentage so recorded), so a right reading of them is a note, not a confirmation; and the same billionth-of-the-amount allowance was used when matching two sources (reconcile.ts) and a value a person entered (events.ts): fixed in the next entry. Tests: 5 new (41 in the file). All tests: 726 in 27 files. Gate passes, numbers unchanged.
- **14 Dec 2026.** Fixed (found in step 11): two sources' figures were taken as exactly the same within a billionth of the amount, which on an amount of crores printed to the rupee is more than a rupee; now only the rounding of the arithmetic is allowed for (a ten-trillionth). A figure a rupee apart from another printed to the rupee still agrees within their printing (no longer "exactly"), and one printed to the paise no longer agrees. The same allowance decided whether a value a person entered is the AI reading's value when a reviewer reopens it: a value changed by a rupee was taken for the reading, which was then turned down for good; it is now the person's own, and the reading stays on offer. Measured on the 13 cases: no field's status, agreement, value or notes changed, no check and no exception count (5,293 lines compared). Tests: 2 (both fail on the old code). All tests: 727 in 27 files. Gate passes, numbers unchanged.
- **14 Dec 2026.** WP4 part 2, step 12: the app (`2c9586f`). The Fields page has "Read single-source values again": which values (every single-source value, or leaving out those the issuer's documents confirm), a cost limit, and "Show the plan first" (how many values, on text pages and on page images, in how many requests, and the cost at list prices for the first requests and at most). It uses the model, effort and key of gap filling and runs only on a model with a list price, within the limit. Scanned pages are rendered in the browser as for OCR and sent in four parts. The run is recorded as one event, as the person who started it (kept on the screen with the reason when it cannot be recorded). After the run: agreements, disagreements (conflicts to resolve), consistent readings with fewer digits, values not found, answers that failed a check, and for page images those not counted (the checks back the engine) and those unconfirmed (an exception each), with links to the values a person must look at. The field panel shows the reading, its page and quote (for a page image, the words printed next to the figure), the model and the date; on a disagreement, both values with their pages and quotes and three choices: keep the engine's value (with a rationale), use the AI reading (the value editor filled in with the reading, its page and quote, recorded as an analyst input), or enter another value. A read-only user sees the results, not the run. Checked in the app on Tonbo (dev server, stand-in API on this machine, nothing sent to a model): the plan (59 values: 56 on text pages in 12 requests, 3 on page images in 1 request; about US$1.13, at most about US$2.19); a run with the wrong-row stand-in (4 disagreements, one kept as the engine's value with a rationale and shown as "Value selected"); a run with the key stand-in (27 agreements, the long-term rating among them, now validated); the scanned price band advertisement sent as four JPEG parts of 1,348 x 2,188 pixels; the audit trail lists the runs as "Second AI readings recorded" and its hash chain verifies. The events were then cleared from that browser. Fixed while checking: a part of a very tall or very large page could be larger than the largest image the model reads whole (2,576 pixels on the long edge, 4,784 image tokens), and that request would be refused; each page is now rendered at the largest scale at which all four parts fit, and an ordinary page keeps the OCR scale (test fails on the old code). The plan counted a part at 3,500 tokens, but the advertisement's parts take about 3,871 each, so a plan now counts each part at the most it can take (4,784). The estimate for a live run of the full set on the 12 held-out cases is now about US$16.01 for the first requests and US$29.73 at most (it was US$15.54 and US$29.26). Tests: 1 new (43 in the file). All tests: 728 in 27 files. Gate passes, numbers unchanged.
- **14 Dec 2026.** WP5 done. The note gets Strengths and Industry profile sections, a recommendation section with the proposal's figures, the SEBI tables of outstanding litigation and contingent liabilities, a rating rationale reader, "not disclosed" records, calculated facts counted as present, and an industry proposal from the exposure book for a person to confirm. Every case reaches 94.4% of note sections or more by the gate's count; that count includes the unconfirmed industry proposal, and without it four cases are at 88.9% (their documents print no rating or outlook). An independent review found 12 problems, a second review of the fixes 7 more and a third check 4 more, all fixed with tests that fail on the old code (`1b4c575`, `b0e8c89`, `23c7de6` and the next commit). Section "WP5" below.

## WP3: fill the gaps with checked AI readings (14 Dec 2026)

**What it does.**
- *Fill gaps with AI* for a whole case (`src/engine/ai/fill.ts`, `src/app/ai/FillGaps.tsx`): after the engine runs, it collects the missing critical fields, then the non-critical fields the IC note uses.
- Pages come from the chapter map first (the field's chapter, and the pages where the same field was read for another period), then from the three merged page searches. Only PUBLIC pages are sent.
- Fields that share pages go in one request where the answer format allows it. Up to 4 requests run at a time (`--ai-parallel`), with progress, time and an estimated cost; a live run stops at the cost limit, counting the requests already in flight.
- Every earlier check is kept, and a period check is added (`src/engine/ai/periodCheck.ts`): the passage, the column heading over the figure or, failing both, the page must place the figure in the period asked for. A passage with figures of more periods than it names, a part of a year ("H1 FY26") or a period named only by its place ("the previous year") is turned away.
- A field not found, or an answer that fails a check, is asked once more with the pages of the whole chapter.
- A checked answer is a suggestion ("AI reading, checked"), never a used value. The analyst accepts the readings one by one, or all at once with one reason recorded with their name. An answer that fails a check stays an exception with the answer shown. After acceptance the case is computed again from its events, so the reconciliation and the cross-checks run again.
- `npm run holdout -- --ai` scores each case twice: the engine alone, and with the checked readings accepted.

**Review.** Four reviewers, each followed by a verifier who tried to refute every finding, read the change: 38 findings, 35 confirmed. Every confirmed finding was fixed with a test that fails on the code before the fix, except three that were about weak tests of code that was right: their stronger tests catch the reviewers' deliberately broken versions of the code instead. A second review of the fixes found 9 not fully fixed and 7 new defects; all 16 were fixed the same way. Test files changed or added: `periodCheck`, `fillGaps`, `fillRecord`, `fillRun`, `fillApp`, `findAnswers` and `holdoutAi`. None of them holds a figure of a case (leak check: 0).

**Numbers (13 cases, 960 hand-checked values, stand-in reader).**

| Run | Engine alone | With checked readings accepted | Wrong while presented as reliable | Readings accepted: right, wrong |
|---|---|---|---|---|
| All readers (`docs/holdout/wp3-ai-stand-in.md`) | 955 (99.5%) | 956 (99.6%) | 0 and 0 | 1, 0 |
| Statement readers switched off (`docs/holdout/wp3-ai-stand-in-statements-off.md`) | 772 (80.4%) | 934 (97.3%) | 2 and 2 | 162, 0 |
| Same, with a stand-in that answers every value from the wrong column (`docs/holdout/wp3-ai-wrong-column.md`) | 772 (80.4%) | 772 (80.4%) | 2 and 2 | 0, 0 (161 wrong-period answers turned away) |

- The stand-in is not a model. It knows the answer key and answers only from the page the key names, when that page is among the pages sent. So these runs measure the page choice and the checks, not a model's reading. The second run shows what the gap filling can add when the engine misses a whole kind of table; the third shows that the checks turn away an answer from the wrong period every time it is tried here.
- The two wrong values in the second and third runs come from the summary-table readers with the statement readers switched off. They are not AI readings.
- Engine-alone numbers are unchanged by WP3: Tonbo 102/102, calculations 24/24, issuer figures 44/44, traceability 100% of 323 values, policy 26/26, note sections 93.8%; twelve held-out cases 853 of 858, 0 wrong while presented as reliable.
- **Live numbers: pending.** No API key is at hand. The dry run estimates a live run of the second plan at about US$99.61 at list prices, over the US$15 limit, so it would be run case by case.

**Gate.** `node scripts/accuracy-gate.mjs` passes: type check, 610 tests in 24 files, Tonbo and the twelve held-out cases as above.

## WP4 part 1: plausibility rules (14 Dec 2026)

**Two kinds of rule.**
- **Guards** (in the readers): the page does not state this value for this field. No reading is written; a note says what was seen, so the field is missing (unless another source has it), its exception says to check the page, and the gap filling of WP3 can look it up.
- **Flags**: the page states a figure, but something makes it doubtful. The value, the reading in use and the choice between sources do not change. The field becomes low-confidence, is never confirmed by a cross-check, and raises one "Implausible value" exception that says what to check. A person confirms, corrects, or accepts the exception with a reason. A value that another, undoubted reading agrees with is not flagged; a value a person decided is never flagged; a value already in conflict gets the doubts in its conflict explanation instead.

**The rules.**

| Rule | Kind | What it catches | Commit |
|---|---|---|---|
| (a) | guard, flag | A fresh-issue count of 0 taken from a cover whose cell does not print Nil or Not applicable; a figure read from a placeholder ("[●]"); a share count of 0 that no cited line prints | `37abd8b` |
| (b) | guard, flag | The offer for sale row (or fresh issue row) taken as the whole offer while the other part is named; the same with a total line printed but unreadable; an exchange circular's offer-for-sale count taken as the total while a fresh issue is named as an amount or a placeholder | `e8b47b9` |
| (c) | flag (check) | A P/E pair that does not fit the price band (P/E at cap = P/E at floor x cap / floor): a lost digit in one P/E figure | `9b865f3` |
| (d) | flag (check) | An offer size beyond every offer share at the price, or below every share at the price less the employee discount, where the exact size check cannot run | `9b865f3` |
| (e) | no promotion | The two price band checks no longer confirm a band (a band misread on both sides passes them) | `2bdb0af`, `9b865f3` |
| (f) | flag | An amount whose unit differs from its table's heading (advertisement), or a statement unit carried from an earlier table onto a page that names another unit | `fe1e4b0` |
| (g) | flag | A statement figure whose column heading prints a date that is not the end of the period it is filed under, or a twin column under the same period, headed with its end, that prints another figure | `ea7b70d` |
| (6b) | reader fix | Column headings dated as "2026-09-30", "30-Sep-2026" or "September 2026" (taken before as a whole year) | `6d82769` |

The machinery (doubts on readings, passed on to values worked out from them; checks that fail values without confirming any, and point a failure at some of their figures only; the holdout column of values flagged by a rule, gated at 0 right values) is in `2bdb0af`.

**What fired on the 13 cases (development data, after fixes).**
- Guards: 0. Readings with a doubt: 0. Values flagged: 0 (0 right, 0 wrong on every case; the gate holds right values flagged at 0).
- Fields, checks and open exceptions: identical before WP4 (`6b0a600`) and after step 6b on all 13 cases (a dump of every field's status, validation, value, flags and cited page, and every check's status), apart from the new checks' own results: the P/E check passes on 12 cases (atomberg prints no P/E pair) and the size bounds pass on 7 and do not run on 2. Tonbo's open exceptions stay 16.
- The three offer-for-sale-only covers (eaaa, mahacoal, tonbo) keep their fresh issue of 0, now cited on the printed "Not applicable" cell.

**First-run mechanisms reached** (replayed with made-up figures; the first-run code was not re-run). Of the 17 values wrong while presented as reliable in rounds A to F, the rules reach 13: the three fresh-issue zeros (refused by (a)), the four offer sizes from the offer for sale row (refused by (b)), the two P/E figures with a lost digit (flagged by (c)), the price band floor misread (already failed by the band checks, now never confirmed), and the three statement values from a six-month column filed as the year (flagged by (g)).

**Not reached by any rule:** a leading digit lost in a non-zero share count (there is no "post = pre + fresh" check), the rating agency named by the grade's prefix, the first of several ratings taken instead of the latest, and the mechanisms that end in a conflict a person already sees (a row label contained in another, cash-flow rows read as balance-sheet items, a peer table read as the issuer's, a short selling-shareholder table). The second reading (part 2) is meant for the share count and the latest rating.

**Tests.** `tests/plausibility.test.ts`, 61 tests with made-up figures only (leak check: no figure of a case). Each new behaviour fails on the code before its step; regression tests pass on both, except where they call a function the step adds. All tests: 685 in 26 files.

**Gate.** `node scripts/accuracy-gate.mjs` passes after every step: Tonbo 102/102, calculations 24/24, issuer figures 44/44, traceability 100% of 323 values, policy 26/26; twelve held-out cases 853 of 858, 0 wrong while presented as reliable, 0 right values flagged.


## WP4 part 2: a blind second AI reading (14 Dec 2026)

**What it does.**
- Picks every critical value that rests on one source family (single-source, low-confidence, or validated only within the issuer's own documents or by a check) and is printed on its cited page of a public document. Values that independent sources state, values a person set, policy and exposure values, classes assigned to what is printed and figures the engine worked out from printed parts are left out.
- Asks the language model for each one blind (the field's name, period and unit, never the engine's value) from the page the engine cited, one request a page. A value not found or failing a check is asked once more with the pages before and after it. A page the engine read by OCR is sent as its image in four overlapping parts, each within the largest image the model reads whole.
- Puts each answer through the checks of gap filling (the figure must be printed in the quoted words, with its scale), then compares it strictly with the engine's value: the same printed figure to the engine's precision, the same date, the same rating grade, the same name.
- An agreement confirms a single-source value; a low-confidence value stays low-confidence. A disagreement on a text page is a conflict, with the engine's value proposed and not applied. A disagreement on a page image is weighed by the cross-checks: a conflict when the checks side with the AI's value, a note when they side with the engine's, and otherwise an "unconfirmed" exception for a person.
- A person keeps the engine's value, uses the AI reading (recorded as an analyst input cited on the AI's page and quote) or enters another. Every run is one audit event with every reading and the engine's value at the time.

**Commits.** Step 8, the engine: `9e45e8b`. Step 9, the record and the pipeline: `59edfde`. Step 10, page images: `96fac06`. Step 11, the holdout's third score with stand-in readers and the cost guard: `95caf51`. The rounding allowance fix: `2228bf6`. Step 12, the app: `2c9586f`.

**Stand-in numbers** (development data: the 12 held-out cases after fixes, the full set; no model was called, live pending).
- 758 values read again: 697 on text pages, 61 on page images; 403 with an answer key.
- Key stand-in (answers the key's value exactly): 163 agreements, all on right values by construction; 0 conflicts; 98 values confirmed, all right; 19 consistent with fewer digits; correct values 853 of 858 before and after.
- Wrong-row stand-in (a real figure from a nearby line of a text page): 39 conflicts, all on right values (false alarms a person must clear); correct values 853 then 814 until a person decides.
- Wrong-column stand-in: 83 answers turned away by the period check, 1 conflict on a right value.
- Misread stand-in on page images (the last digit changed): 35 compared, 0 counted as conflicts, 10 set aside because the checks back the engine, 21 unconfirmed (an exception each, on a right value), 4 agreeing because the changed digit is below the engine's figure.

**What these numbers do not say.** The stand-ins know the answer key, so they show what the comparison, the checks and the screens do with a right or a wrong reading, not how well a model reads, and nothing about catches: no case had a value wrong while presented as reliable after its fixes. The numbers that count come from step 13, a live run on a new IPO's first run. The full set of the 12 cases is estimated at about US$16.01 for the first requests and US$29.73 at most at list prices, so under the US$15 limit it must run in at least two groups of cases.

**Known limits.**
- The text path has no arithmetic gate: a real figure from the wrong line passes the checks and becomes a conflict (the wrong-row false alarms). It costs a person's time, never a wrong value in use.
- Several readers record a precision of 0.01 for figures printed without decimals, so a right reading of them is only "consistent with fewer digits" (18 of the 19), a note, not a confirmation. Not changed here.
- An image reading the checks cannot decide is an exception on the value, even when the engine is right (21 under the misread stand-in).

**Tests.** `tests/secondReading.test.ts`, 43 tests with made-up figures only (leak check: no figure of a case), and the holdout stand-in tests. Each new behaviour fails on the code before its step. All tests: 728 in 27 files.

**Gate.** `node scripts/accuracy-gate.mjs` passes after every step, numbers unchanged: Tonbo 102/102, calculations 24/24, issuer figures 44/44, traceability 100% of 323 values, policy 26/26; twelve held-out cases 853 of 858, 0 wrong while presented as reliable, 0 right values flagged.

## WP5: a complete IC note on any IPO (14 Dec 2026)

**What changed** (by the work package's items).
- *Recommendation* (`69e6e34`): the section shows the proposed amount, shares, bid price, bank holding, application category and the indicative policy outcome, with a table of what stands before a decision (each policy breach and the approval it needs, each policy check not settled, each open critical exception). The analyst's recommendation and rationale stay empty and are listed as pending. After the review, the engine itself (not only the screen) refuses to submit a note without them or without a proposed amount, and the section lists a missing amount as critical.
- *A calculated fact counts as present* (`69e6e34`): the post-issue promoter holding and the peer P/E average, when the documents do not print them, are shown as "calculated, not read from the documents" with the formula and inputs. **Wording differs from the package**, which asks for "calculated, not stated in the documents": the engine knows only that it read no value, not that no document prints one, so the label says what it knows. The calculated peer average does not lower the severity of its exception (it may average another set of peers than the offer document's).
- *Not disclosed* (`5c87db7`): an analyst or reviewer records that the documents do not disclose a value, with the pages checked and a reason. The value stays empty, so calculations and policy checks still treat it as missing; the section shows the line and counts as populated. An analyst's record of a critical value needs a reviewer to accept it. Records and withdrawals are in the audit trail.
- *Industry proposal* (`3c6ba02`): the title of the industry report the offer document draws on and the first sentence of its business chapter are matched, on this machine, to the industries of the bank's exposure book through one sector vocabulary (`catalog/sectors.ts`). The industry they share is proposed at low confidence for a person to confirm in one click; where none fits, the document's own words are proposed and the exposure lookup says no existing investment was found. The bank's classification is now INTERNAL and shown in the Investment Policy section, which no model drafts. The hard-coded keyword classifier is gone.
- *Readers* (`60ab210`): the business sentence, promoter shares sold, the SME offer size and its objects.
- *Strengths and Industry profile* (`afc64d7`): two sections in both templates. Strengths lists the qualitative factors of Basis for Offer Price, or else Our Competitive Strengths. Industry profile names the industry report and quotes up to three sentences of Industry Overview that size the issuer's market and its growth. Every row cites its own page.
- *SEBI summary of outstanding litigation* (`3e90a3b`): the table of cases by and against the company, its subsidiaries, directors, promoters and managers, by kind of case, with the amounts, read as printed from the prospectus or the abridged prospectus. Found on 13 of 13 cases (the commit message says 12: the thirteenth was fixed before the commit). Rows that print fewer figures than the table has columns are named, and the field is then low-confidence (mahacoal; one row of eaaa). After the review: Foodlink's table is read whole, 12 rows (it was cut after 3 rows without a word, at a cell that wraps onto the next line), each row of a table that runs over pages cites its own page, and a table that stops at a line it cannot read says so.
- *Summary of contingent liabilities* (`2d47973`): every item with its amount, in the one column of the latest date or a column for each period, as printed. Read on 13 of 13 cases; atomberg has one row with 2 of 3 amounts, named as a doubt.
- *Rating rationale* (`eb955ff`): a reader for the releases of CRISIL, ICRA, CARE, India Ratings, Acuité, Infomerics and Brickwork (long-term rating and outlook, short-term rating, rated instrument, agency, date). Previous, withdrawn and "upgraded from" ratings are left out and named; two current long-term grades are both shown at low confidence and not settled. The document keeps rank 2 and is reconciled with the prospectus. Fixed in passing: rating grades were compared as text with punctuation dropped, so "A" and "A-" from two sources counted as agreeing; they are now compared as printed, signs included, and differ as a conflict (test fails on the old code). **No case has a rating rationale**, so the reader is tested only on made-up releases written after each agency's published format, not on a real one.
- *Report* (`2556eb6`): the AI summary of the holdout report gives each case's note sections before and after the checked readings are accepted, and the lowest case.

**Note sections populated.** Measured by `npm run holdout` (13 cases, development data, after fixes). "Engine alone" is the gate's count. It counts the industry proposal as present before a person confirms it, so the next column leaves the proposal out. "With AI" is `--ai --ai-task gaps` with the key stand-in (not a model; live pending).

| Case | Before WP5 | Engine alone | Without the unconfirmed industry proposal | With checked AI readings accepted (stand-in) | Section still empty, and why |
|---|---|---|---|---|---|
| ajpack (SME) | 13/15 (86.7%) | 17/17 (100%) | 16/17 (94.1%) | 100% | |
| atomberg | 14/16 (87.5%) | 17/18 (94.4%) | 16/18 (88.9%) | 94.4% | Credit rating: the offer document prints none ("credit rating is not required for the Offer") |
| crystal | 14/16 (87.5%) | 18/18 (100%) | 17/18 (94.4%) | 100% | |
| eaaa | 13/16 (81.3%) | 17/18 (94.4%) | 16/18 (88.9%) | 94.4% | Credit rating: grades by year are printed (risk factors), no outlook |
| fibe | 15/16 (93.8%) | 18/18 (100%) | 17/18 (94.4%) | 100% | |
| foodlink | 13/16 (81.3%) | 18/18 (100%) | 17/18 (94.4%) | 100% | |
| lalbaba | 15/16 (93.8%) | 18/18 (100%) | 17/18 (94.4%) | 100% | |
| mahacoal | 13/16 (81.3%) | 17/18 (94.4%) | 16/18 (88.9%) | 94.4% | Credit rating: none printed |
| matangi | 12/16 (75.0%) | 17/18 (94.4%) | 16/18 (88.9%) | 94.4% | Credit rating: none printed |
| maxwell (SME) | 13/15 (86.7%) | 17/17 (100%) | 16/17 (94.1%) | 100% | |
| swara | 14/16 (87.5%) | 18/18 (100%) | 17/18 (94.4%) | 100% | |
| tonbo | 15/16 (93.8%) | 18/18 (100%) | 18/18 (100%) | 100% | (its industry is confirmed in its case manifest, a person's record, so it is not an unconfirmed proposal) |
| watrana (SME) | 11/15 (73.3%) | 17/17 (100%) | 16/17 (94.1%) | 100% | |

- **Done when, as the package states it:** every case reaches at least 90% and the gate passes. **This count includes one-click confirmations:** the industry proposal counts as present before the analyst confirms it. Without it, four cases are at 88.9% (atomberg, eaaa, mahacoal, matangi); with the confirmation, the lowest is 94.4%.
- The four 88.9% cases miss the same section, Credit rating, because their documents print no issuer rating or no outlook. No reader, AI or other, can fill that. It fills when the analyst records "Not disclosed" with the pages checked (a person's action) or adds the agency's rating rationale.
- The AI step changes no section on these cases (lowest 94.4% before and after): the gaps left are values the documents do not print. The live figure is pending (no API key).
- Two more sections per template (Strengths, Industry profile), so the denominators grew: 16 to 18 (Mainboard) and 15 to 17 (SME).

**Other numbers** (gate, development data): gold values unchanged on every case (Tonbo 102/102; twelve held-out cases 853 of 858; 0 wrong while presented as reliable); calculations up on nine cases (ajpack 94 to 95, crystal 126 to 127, eaaa 121 to 122, foodlink 86 to 90, mahacoal 116 to 117, matangi 79 to 82, maxwell 119 to 121, swara 97 to 98, watrana 82 to 85); critical fields missing down on eight (ajpack 6 to 4, crystal 3 to 1, eaaa 4 to 2, foodlink 3 to 1, mahacoal 5 to 3, matangi 6 to 4, swara 3 to 1, watrana 8 to 5); Tonbo traceability 100% of 328 values (323 before).

**Tests.** New: `industry`, `noteProfile`, `litigation`, `contingent`, `rating`, `readerMisses`, and more in `noteCompleteness`, `sectionMap`, `holdoutAi`; made-up figures only (leak check: 0 on every new file). Each new behaviour fails on the code before it. All tests: 829 in 34 files after the reviews (728 in 27 before WP5).

**Gate.** `node scripts/accuracy-gate.mjs` passes after every commit; the floor was raised with `--update-baseline` as sections rose.

**Independent review.** A fresh reviewer read the diff of the package against CLAUDE.md and found 12 problems. All are fixed, each with a test that fails on the code before the fix (`1b4c575`, `b0e8c89`); gate numbers unchanged:
1. A person's selection of a reading carried over when the reading later gave another value (a renamed row of the exposure book). Now it holds only while the value is the one selected; otherwise the field says who selected what and waits for a new selection.
2. The contingent liabilities table could come from the wrong page or table. Now it is read only under its heading.
3. The litigation table stopped without a word at a cell that is not a figure. Now such cells are kept as printed with a doubt, wrapped cells are joined, and a cut is said.
4. A record that a value is not disclosed (with the pages the analyst typed) and a value a person corrected went into the model's draft input. Rule 5 forbids this; now nothing a person entered is sent.
5. The industry proposal left out other book industries of the same sector without naming them, and two wordings matched the wrong sector ("banking software" read as banks, plastic films read as media). Now the left-out industries are named, a sector word right before another sector's word only qualifies it, and the note says a breach resting on an unconfirmed value is still a breach.
6. The rating reader dropped the current rating in "from X to Y" and where "from" stood in an instrument's name, lost ICRA's rating watch signs, and did not flag credit enhancement (CE/SO) ratings. All four fixed.
7. The calculated peer P/E average lowered its exception to low. Fixed (see above).
8. Litigation rows on a continuation page cited the first page; a unit printed on its own line was lost. Fixed.
9. A table a person corrected was shown as a quote of the document. Now it is cited to the person.
10. The recommendation section counted as complete with no proposed amount, and only the screen blocked submission. Fixed in the engine.
11. A case manifest's industry confirmation confirmed the first of several proposals. Now it must name the value when there are several.
12. A rating rationale's date was not used for the point-in-time rule. Now it is the document's version date, so a release dated after the appraisal is set aside.

**Second review** (a fresh reviewer, on the fixes only) found 7 more problems; all fixed in `23c7de6`, each with a test that fails on the code before it, gate numbers unchanged:
1. A selection still held when the reading selected was gone, and a selected table was never checked (the screen records no table in the trail). Now a gone reading ends the selection, and a table is compared by a fingerprint kept with the selection. A table selection recorded before this change holds while its reading is there.
2. Values a person corrected still reached the model through six other tables of the note (selling shareholders, objects, financial summary, peers, anchors, top risks) and through calculations built on them, and those rows were cited to the document. Now every line or row that shows or is worked out from such a value is marked and never sent, and a row showing it is labelled and cited as the person's.
3. The contingent heading test refused headings that end in a date ("as at March 31, 2026") or carry "(Rs. in million)". Fixed; none of the 13 cases was affected.
4. A generic head word swallowed the sector before it ("Defence Equipment Manufacturing" read as capital goods only). Now the sector word before "engineering" or "equipment manufacturing" names the sector, and a word that only qualifies another is named in the proposal when the book has its sector.
5. An amount of 0 passed the submission check, and an approval was not checked by the engine. Now 0 is no amount (as in the policy checks), and a note is approved only once submitted, by someone other than the submitter. Two older tests approved a note without that flow; they now write the recommendation and submit first.
6. Previous ratings named with linking words ("revised from a rating of", "earlier at") were read as current; the policy's rating check gave no "rests on values not yet confirmed" wording on a breach and passed a CE rating. All fixed: a CE or SO rating goes to a person.
7. A manifest confirmation that named no value settled a disagreement between the proposal and an exchange's own classification. Now it confirms only where every reading gives the same industry.

**Third check** (a fresh reviewer, on `23c7de6` only) confirmed the fixes for submission and approval, the manifest confirmation and the rating policy check, and found four more problems, fixed in the next commit with tests that fail on the code before it:
1. The template draft sent with the section's facts (`current`) still carried sentences that show a corrected value (a typed description of the business went to the model). Now those sentences are left out of it too.
2. A selection held when the document of the selected reading was removed, a snapshot rejected or a release post-dated (the reading is then set aside, not gone). Now that ends the selection too.
3. The new heading test refused real heading forms ("not provided for", "and capital commitments", "as at 31-03-2026", "as restated", "in ₹ million", "are as follows"). All are read now; sentences are still refused.
4. "Equipment manufacturing" had been taken as a generic head word, so "Construction Equipment Manufacturing" proposed construction. Equipment makers are capital goods again; "engineering" stays generic, and defence or aerospace equipment is named in the defence sector's own words.
Also fixed: the words that mark a previous rating no longer reach across a comma or semicolon ("In supersession of the previous rating, the rating is …" kept the current rating out), and a table row showing only a person's value cites the page of the checked reading they accepted, then the person, and no longer the document's old reading.

**Known gap, for WP6.** The other policy checks built on calculations (market capitalisation, free float, the stop-loss and the exposure age) do not yet look at the confidence of the values beneath the calculation. A pass there is not marked conditional when an input was read with low confidence. That belongs with the policy work of WP6.

**Industry proposals and Tonbo** are unchanged by the fixes on all 13 cases. Tests: 829 in 34 files.
