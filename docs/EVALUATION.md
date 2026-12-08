# How VeriIPO is evaluated

The problem statement sets six targets: extraction accuracy of 95% or more, 100% numerical accuracy, 100% traceability, policy compliance, at least 90% of note sections filled, and at least 60% time saved. This page explains how each one is measured on the Tonbo Imaging reference case. `npm run eval` produces the numbers ([evaluation-results.md](evaluation-results.md)). `npm test` checks the same things as pass/fail tests, so a change that breaks one of them fails the build.

## 1. The gold set (extraction accuracy)

`data/gold/tonbo.json` has 102 values, each checked by hand against the source page:

| Source | Values | How they were checked |
|---|---|---|
| Red herring prospectus | 63 | Read from pages 1, 2, 3, 75, 89, 92, 94, 95, 129, 144, 145, 149 and 478. For the statement and KPI pages, the column order (3 months to June 2026, FY2026, FY2025, FY2024) was also confirmed on the rendered page image, because a column mix-up is the most likely silent error. |
| Exchange issue information | 5 | Price band, lot size and employee discount from the NSE post-anchor circular. |
| Price band advertisement | 5 | P/E at the cap and floor, offer size at the cap and floor, market capitalisation at the cap (OCR pages, checked on the page image). |
| Anchor allocation filing | 6 | Letter page 1 and the allocation table on page 4: 43 investors, 36,48,013 shares, ₹2,55,36,09,100, mutual fund share 57.72%. |
| Investment policy extract | 15 | Thresholds and clauses from the synthetic policy (OCR pages), compared with the generator that wrote it. |
| Exposure summary | 8 | Net worth, CME, IPO book and industry figures from the synthetic workbook, compared with the generator. |

Each entry has the expected value, the file and page, and an *evidence* string that must appear in that page's text. A test checks the evidence for all 102 entries, so the gold set cannot drift away from the documents.

A value counts as correct only if it equals the gold value exactly (money in rupees, percentages as percent numbers, dates as ISO dates). A second check confirms that the value cites the page the source hierarchy should use. When the same figure is printed in several documents, the gold entry lists the accepted alternatives.

The gold set also records one known OCR misread. The Jansatta (Hindi) advertisement prints an average peer P/E of 81.62, and OCR reads it as 8.62 (84.62 before the OCR change in section 11). The page image confirms 81.62. The test expects that reading to be set aside as a misread, because the RHP, read from its text layer, states 81.62. It must not become a conflict, and it must not be used.

The Kannada edition (Vishwavani) is read with Kannada and English OCR; the advertisement in it is printed in English. It prints the same P/E at the cap and floor (78.83 and 74.89), the same offer size at the cap and floor and the same market capitalisation at the cap, all checked on the page image. Where its OCR reading of one of these figures has a higher confidence than the Financial Express reading, the value cites the Vishwavani page, so the gold entries of these five values list it as an accepted alternative.

**Result: 102/102 values read correctly, 102/102 citing the expected page.**

Coverage beyond the gold set is reported from the whole field catalogue: 350 fields, 331 applicable, 323 with a value, 212 confirmed by two independent sources. Missing: 1 critical field (post-issue promoter holding, not stated in the documents; a calculation is offered, not filled in) and 1 non-critical field (the outstanding litigation summary). Mandatory coverage is 99.3%.

## 2. Numerical accuracy

Two independent checks:

- **Re-derived by hand.** 24 calculations are written in the gold file as plain arithmetic from the gold inputs, for example `Math.floor(200000000 / 700 / 21) * 21` for the shares the bank can apply for in whole lots. The engine's unrounded value must equal the arithmetic to within 1e-9 relative. These cover market capitalisation, P/E and P/B at the cap, offer size, proposed shares and investment, bank holding, promoter and public float after the issue, EBITDA and its margin, growth and CAGR, the anchor book, all limit utilisations, the age of the exposure data and the stop-loss price. **24/24.**
- **Issuer-reported figures.** Where the RHP reports a KPI (EBITDA, margins, ROE, ROCE, growth, working capital days, NAV, P/E, and total borrowings in the capitalisation statement), the engine recalculates it from the statements. The result must agree at the precision the issuer printed. **44/44.**

The IPO Working repeats every calculation as a live Excel formula. The test opens the generated xlsx and recomputes every formula with a small formula evaluator (tests/helpers/xlformula.ts). Each one must equal the engine value, and each policy row's "agrees" column must say yes. The test then changes the proposed amount and the bid price in the Parameters sheet and checks that the share count recalculates.

Guards are tested too. The operating cash flow to EBITDA ratio for the June quarter has a negative EBITDA, so it is refused as *negative denominator*. Growth for the 3-month stub against a 12-month year is refused as *non-comparable period*. FY2024 growth is refused as *missing input*, because FY2023 is not in the RHP. Each refusal is listed as an "unsupported calculation" exception. None is filled with a number.

## 3. Traceability

Every value in use must cite a document that was ingested and a page inside it. For readings taken from text by a pattern, the quoted line must appear on that page. Spreadsheet and snapshot values cite their sheet and cell or their JSON field instead. List and table fields cite the rows they summarise. **100% of 323 values.** Reviewer corrections and analyst inputs must carry a reason and a source. The original readings stay attached to the field.

## 4. Policy compliance

The 13 rules are evaluated in two scenarios. The expected status of each rule is in the gold file:

- **Pre-bid, 14 Oct 2026** (after the anchor allocation, before bidding), proposing ₹20 crore at the cap in the QIB category. R6, the industry IPO limit, **fails**: Aerospace and Defence would reach ₹52.00 crore against a ₹50 crore limit. R7, the stop-loss, is **conditional** (a trigger price of ₹665 is set from the ₹700 acquisition price). Everything else passes.
- **Post-listing review, 4 Dec 2026.** R13 **fails** because the exposure summary is older than 45 days. R6 and R8 to R12 move to **manual review**, because they depend on that stale data. The overall conclusion is withheld.

Each rule must also show that its threshold and clause were read from the policy text. The clause text must appear on the cited policy page. **26/26 statuses as expected.**

## 5. Note sections filled

The Mainboard template has 16 applicable sections. A section counts as filled when it has its required facts, calculations or tables. **15 of 16 (93.8%).** The one section not filled is the analyst's recommendation, which VeriIPO leaves to the analyst on purpose. *Key risks* is filled, but it lists the litigation summary as missing. *Market information* applies only after listing, so it is not counted before bidding.

## 6. Time saved (estimate)

There is no measured baseline from the bank's desk, so the gain is an estimate with stated assumptions. The report prints the assumptions, and they can be changed on the command line.

- **Done by hand:** finding, entering and noting the page of each value (2 minutes × 323); building and checking each calculation (2 minutes × 129); reading a policy clause and recording the check (6 minutes × 13); drafting each note section (15 minutes × 16). About 20 hours.
- **With VeriIPO:** the measured machine time (6.1 minutes including OCR in the run in the report, with other apps running on the laptop), plus people working through each open exception (4 minutes × 16), approving each section (3 minutes × 16) and spot-checking 10% of the values against the page (1 minute × 33). About 2.5 hours.

Estimated gain: about 87%. If the manual times were half of those assumed, the gain would still be about 75%. Writing the recommendation is the analyst's work in both cases, so it is not counted.

## 7. The optional language model features

The language model features are not part of the six targets: no number in the results above comes from a model. Their checks are tested in `tests/ai.test.ts` (40 tests):

- **The checks themselves**, on fixed text: a quoted passage is found on its page even with different line breaks, dashes, quotes or letter case, and a passage that is not there is rejected; figures compare by value (1,21,74,046 equals 12,174,046), labels such as FY2026 or S1 are not figures, and a figure no source contains is flagged; dates in the forms Indian offer documents use; the scale of an amount.
- **The data boundary.** The page file of the reference case holds public documents only, documents taken out of a case are not searched, and a request sends no internal document. Sections that use internal data, and the summary, policy, exceptions and recommendation sections, are never drafted. Narrative a person wrote is not sent.
- **The model calls**, with the real Anthropic SDK against a local stand-in for the Messages API that streams replies with citations, as the API does. The tests use the real public pages of the case. A correct cited answer passes; a quote that is not on its page, a figure not in any quote, and an answer with no citation fail. *Find with AI* proposes the FY2024 net asset value per share (₹45.77, RHP page 409 or 433; the extractors now read this value themselves, section 10, so the test empties the field first) and FY2025 borrowings (₹781.35 million, converted to rupees); the same answer with the scale given as crore, a figure not in the quote, a date not in the quote, and NOT FOUND are all refused. A draft with a figure that is not in the section is flagged. Errors (refusal, cut-off answer, wrong key, unknown model, bad request, stop) come back as plain messages, and a server-side fallback is reported with the model that answered.

The three screens were also used in the browser against the same stand-in, with a dummy key and the API address set to the stand-in. A cited answer was marked checked; an answer with a figure no quote contains was marked not verified. *Find with AI* proposed ₹45.77 (then a missing value) with its quote and page and opened the value editor filled in with them (nothing is recorded until the analyst saves); a value the pages do not state came back as not found, naming the pages searched. A draft with a figure that is not in the section could not be saved until the figure was removed, and the saved draft was labelled with the model and the person who saved it. Sections that use internal data offered no AI drafting.

What these tests do not show is how good a live model's answers are. `npm run eval:ai` measures it: it runs *Ask*, *Find with AI* and *Draft with AI* on the reference case's public pages with your own API key and scores the answers against the hand-checked values (an answer counts only if it passes the checks above and has the expected figures). It sends 18 requests: 6 questions, 10 value searches (each as if the extractors had not found the value) and 2 section drafts.

**Live run, 7 December 2026,** with Claude Opus 5.5 (`claude-opus-5-5`) on Anthropic's API, over the 598 public pages.

| Run | Ask | Find | Draft | Cost at list prices |
|---|---|---|---|---|
| [First run](live-model-check-first-run.md) | 5/6 | 8/10 | 2/2 | US$1.44 |
| [After the fixes below](live-model-check.md) ([replies](live-model-check-replies.json)) | 5/6, and the sixth lost to a dropped connection | 10/10 | 2/2 | US$1.31 |
| [The six questions again](live-model-check-questions-again.md) ([replies](live-model-check-questions-again-replies.json)) | 6/6 | - | - | US$0.64 |

The first run found a defect in VeriIPO, not in the model. Asked for the upper end of the price band, the model wrote the passage it cited on the value line and then the value ("Price Range Rs. 665 to Rs. 700 per Equity Share → 700"). The reader took the first figure on the line, 665, and the check passed it, because 665 is in the passage: a wrong value presented as checked. Now the value is read first from what the model wrote in its own words, outside the text it cited; a line that gives a range (665 to 700) or two dates proposes nothing, and the prompt asks for the bare value and only the end of a range that is asked for. The prompt alone does not settle it: in the run after the fix the model still wrote the cited passage first for two of the ten values (the price band and the anchor price), and both were read correctly. The other two failures of the first run: an answer gave the date of the exchange notice (12 October 2026), which the model is sent with each page but the check did not count, so the answer was marked not verified (the document titles and dates sent with the pages now count); and a lot-size answer had the right value, 21, but cited a passage without it, which the check rightly refused. Each fix has a test built from the reply that showed it, and each test fails on the old code.

A second full run in between lost its report when its last request hit a dropped connection, because the script stopped at any connection error as if the address were wrong. It now stops only if the first request fails that way; later failures are recorded, and the report and the replies are always written. All the runs, with the lost one and three debugging requests, cost about US$5 at list prices.

**Effort max, 8 December 2026.** The runs above use the app's setting: adaptive thinking at effort medium. `npm run eval:ai -- --effort max` sends the same 18 requests with the model thinking as much as it chooses to (`--effort` takes low, medium, high, xhigh or max; medium is the default, as in the app). This run also used the reference case as rebuilt with the OCR change of section 11. [Report](live-model-check-max.md), [replies](live-model-check-max-replies.json).

| Run | Effort | Ask | Find | Draft | Output tokens, thinking included | Time | Cost at list prices |
|---|---|---|---|---|---|---|---|
| After the fixes, 7 December | medium | 5/6, and the sixth lost to a dropped connection | 10/10 | 2/2 | 6,980 | 502 s | US$1.31 |
| The six questions again, 7 December | medium | 6/6 | - | - | 3,180 | 33 s | US$0.64 |
| Effort max, 8 December | max | 6/6 | 10/10 | 2/2 | 1,09,672 | 922 s | US$3.54 |

At effort max the model wrote about 16 times as many output tokens, most of them thinking, and the run cost about 2.7 times as much, for the same score: every answer was already right at medium. These 18 requests are too easy to show what more thinking adds; that would need harder questions, such as ones whose answer is spread over several pages or has to be worked out from several tables. So the app keeps effort medium. The run took US$3.55 off the API credit balance, in line with the list-price estimate.

**Effort max on three new IPOs, 8 December 2026.** The runs above are about the reference case, which VeriIPO was built on. `npm run eval:ai -- --case <name> --effort max` sends the same kinds of request about the three IPOs of round E (section 8), which played no part in building the engine or these checks: the same five questions (price band, bid lot, revenue and profit for fiscal 2026, anchor price, face value), the lead managers and registrar, and the credit rating where the IPO has one; the same ten value searches, less any the IPO has no value for (Swara has no listed peers); and the issue structure and valuation drafts where everything in the section is public. Answers are scored against round E's gold values, written before any run. Reports, with the replies beside them: [Matangi Rubber](live-model-check-new-ipos/matangi-max-first-run.md), [Swara Baby Products](live-model-check-new-ipos/swara-max-first-run-completed.md), [A J Packaging](live-model-check-new-ipos/ajpack-max-first-run-completed.md).

| IPO | Requests | Ask | Find | Draft | Output tokens, thinking included | Cost at list prices |
|---|---|---|---|---|---|---|
| Matangi Rubber | 17 | 6/6 | 8/10 | 1/1 | 1,25,414 | US$3.70 |
| Swara Baby Products | 18 | 6/7 | 7/9 | 2/2 | 1,36,138 | US$3.97 |
| A J Packaging | 18 | 5/6 | 8/10 | 2/2 | 1,24,093 | US$4.24 |
| All three | 53 | 17/19 | 23/29 | 5/5 | 3,85,645 | US$11.91 |

45 of the 53 requests passed (84.9%), against 18 of 18 on the reference case at the same effort. None of the 8 misses was a wrong value presented as checked: in 6 the model had the right answer but the checks could not trace it to a passage it cited, and in 2 it answered NOT FOUND because the page search had not sent the page with the value. So on documents they were not built on, the checks let through only answers whose figures are in a quoted passage on its page, at the price of refusing some right ones. A request took about a minute (Matangi 1,049 s for 17, A J Packaging 1,045 s for 18), and the model wrote about 7,300 output tokens per request, most of them thinking.

What did not pass, and why:

- **Shares before the offer, Matangi and Swara: not found.** The keyword search for the field sent pages that print related share counts, but not the capital structure page that states the total under "Issued, subscribed and paid-up share capital before the Offer" (Matangi's RHP page 96, 2,28,55,450 shares; Swara's page 113, 24,42,84,747). On Matangi the model saw the promoters' 1,85,37,474 shares and their 81.11% of the capital and would not work the total out from them; on Swara it saw the count from before a bonus issue and said why that was not the answer. Both did what the prompt says: never calculate a value, never take one for another date.
- **Citations that do not carry the value: four right values refused.** The check accepts a value only if a passage cited on its value line contains it. Matangi's offer opening date (1 December 2026) and A J Packaging's peer average P/E (34.17) cited passages without the figure, and A J Packaging's anchor price (₹180) cited nothing. Swara's upper end of the price band (₹111) cited two passages that contain it, but on the "where" line, not the value line; only this one would pass a check that took citations from anywhere in the answer.
- **The price band read from OCR text: two answers refused.** Swara: the model answered ₹105 to ₹111 and said that the text of the scanned advertisement shows the rupee sign as a 3. The passage it cited reads "PRICE BAND: 3105 TO 111", so 105 is in no quote and the answer is not verified. The extractors repair this misread when the multiples of the face value printed in the same advertisement confirm it (section 8, round D); the check compares figures as they stand in the page text. A J Packaging: the search sent the Hindi edition, whose OCR text reads "PRICE BAND: र75 TO ¥480", and not the English one. The model gave ₹175 to ₹180 as its reading of damaged text, said it could not copy the band as printed, and asked for a clean copy of the advertisement. Both refusals are on the safe side: a reviewer opens the page.
- **Matangi, valuation section: not drafted.** Its calculation of the P/E against the peer average lacks an input (the P/E at the cap price was not read), and an input the engine cannot place counts as internal, so the section is treated as internal and never sent.

Nothing was changed after these runs: as with round E's extraction faults, a fix would make these IPOs development data. The general fixes the misses point to are search words for the capital structure heading, ranking an English edition of an advertisement before a regional one, the rupee-sign repair in the check's figure matching, and, as a choice to weigh, taking citations from anywhere in a *Find with AI* answer.

The run was cut short once. The Mac went to sleep with its lid closed at 14:15, during Swara's sixth request, and stayed asleep until 17:41. Swara's other 13 requests and A J Packaging's first failed with no connection, and the key, made to last three hours, expired in the meantime. Those reports are kept as they were ([Swara](live-model-check-new-ipos/swara-max-first-run.md), [A J Packaging](live-model-check-new-ipos/ajpack-max-first-run.md)). A new option, `--resume <replies file>`, finished the run with a new key: Swara's five replies were scored again from the saved file, which gives the same five rows as the first report, and only the requests that had no reply were sent. The Console shows US$6.34 spent on the first key, against US$5.32 for the replies received; the difference is most likely requests the server answered after the Mac had gone to sleep, whose replies never arrived. So the three IPOs cost about US$12.90 in all: US$11.91 for the replies scored and about US$1 lost to the interruption.

## 8. IPOs not used to build the engine

The gold set above comes from the case the engine was built on, so it cannot show how VeriIPO does on a new IPO. Nine more IPOs were used for that, in four rounds of gold values (A, B, D and E; round C checked tables). Rounds A, B and D followed all four steps below; round E stopped after step 2, so its three IPOs are still test data:

1. Collect the public documents and write the gold values by hand from the pages, before running anything (`data/gold/<case>.json`, with file, page and evidence for each value, as for Tonbo).
2. Run `npm run holdout` once and keep that report unchanged (`docs/holdout/*-first-run.md`, read-only).
3. Fix what failed, in general code only: a new layout or wording, never a value or a page number for one case. Tonbo must still score 102/102 after every fix.
4. Run again and save the after-fix report.

Every gold value ends as correct, wrong (presented as reliable, or flagged low-confidence), sources disagree (left to a person) or missing (reported as an exception). Values that depend on the final issue price (offer size, shares after the issue) are scored apart, because the documents state them only at the cap or the floor.

| Round | Case | Board | Values | First run | After fixes |
|---|---|---|---|---|---|
| A | Crystal Crop Protection | Mainboard | 79 | 37 correct (46.8%), 4 wrong, 2 disagree, 38 missing | 78 correct (98.7%), 1 missing |
| A | EAAA India Alternatives | Mainboard | 68 | 27 correct (39.7%), 2 wrong, 4 disagree, 35 missing | 68 correct (100%) |
| B | Maxwell Engineering Solutions | SME | 68 | 29 correct (42.6%), 1 wrong, 1 disagree, 37 missing | 67 correct (98.5%), 1 missing; 68 (100%) after round C |
| D | Foodlink F&B Holdings (India) | Mainboard | 71 | 62 correct (87.3%), 1 wrong, 8 missing | 71 correct (100%) |
| D | Mahanadi Coalfields | Mainboard | 76 | 45 correct (59.2%), 3 wrong, 6 disagree, 22 missing | 75 correct (98.7%), 1 missing |
| D | Watrana Rentals | SME | 72 | 17 correct (23.6%), 1 wrong, 1 disagree, 53 missing | 71 correct (98.6%), 1 missing |
| E | Matangi Rubber | Mainboard | 75 | 19 correct (25.3%), 2 wrong, 54 missing | not fixed (test data) |
| E | Swara Baby Products | Mainboard | 71 | 69 correct (97.2%), 2 missing | not fixed (test data) |
| E | A J Packaging | SME | 77 | 41 correct (53.2%), 2 wrong, 7 disagree, 27 missing | not fixed (test data) |

What the first runs showed: the extractors found the standard SEBI sections, but wording and layout differ more between issuers than the Tonbo case suggested. Examples: rating text in a different place, a table split across pages with no header on the second page, a combined "Basic/ Diluted EPS" row, a total row garbled by OCR, an SME issue with a market maker portion and no OFS, and dates written "March 31,2026". Most failures were missing values, which the engine reports as exceptions. Seven values were wrong on a first run; none is wrong after the fixes.

Round B is the better test of the round-A fixes: Maxwell was run after them and still found only 42.6% on its first run, mostly because an SME prospectus is laid out differently. After its own fixes it is development data too. So the first-run figures, not the after-fix ones, are the estimate for a new IPO.

Round C covered what the gold values cannot: tables. A table with the right totals and the wrong rows passes every automatic check, so each of the 20 tables of the four cases (selling shareholders, use of fresh issue proceeds, listed peers, anchor allocations, risk factors) was compared row by row with its page before any change. On that first reading 8 were right, 4 wrong while presented as reliable (a Tonbo cost of acquisition matched to the wrong seller, peer figures under the wrong headings for Crystal and EAAA, and EAAA's anchor names and categories), 7 missing and 1 with the wrong status. After general fixes 18 are right, Maxwell's anchor table (read from a scan, every row checked by arithmetic) is marked for a person to confirm 3 of its 9 names, and Crystal's scanned anchor table is still not stated because the rows that read add up to only 46,15,177 of the 49,98,708 shares. The same rounds brought Maxwell's anchor investor count, its last missing gold value, to 68 of 68. Two inconsistencies inside the documents are shown as exceptions and not corrected: one printed P/E in EAAA's peer table, and Maxwell's industry P/E, which matches none of the peers its RHP lists on the next page.

Round D, on 8 December 2026, repeated the test after all the fixes above, on three IPOs not used to build the engine: Foodlink F&B Holdings (India) and Mahanadi Coalfields (Mainboard) and Watrana Rentals (SME). Their 219 gold values were written from the pages before the first run. The first run found 124 (56.6%), with 5 values wrong while presented as reliable, 7 left as disagreements between sources and 83 missing. One price-dependent value was also wrong: Foodlink's cover prints "Fresh Issue of up to [●] Equity Shares", and the reader stated zero new shares. So the earlier fixes carried over only in part (Foodlink 87.3%, Watrana 23.6%). What failed, and the general rule now in the code:

- **Document layout.** Watrana's prospectus heads its contents page "Table of Content" and writes its section titles as "SECTION - III INTRODUCTION". No section was found, so every reader that looks inside a section found nothing (11 of its 58 prospectus values). Both forms are now read. Its cover table wraps each cell over several lines ("Fresh Issue of up to" / "49,02,000 Equity Shares"), which is now read down the column, and it leaves the post-issue share count blank, which is now the pre-issue count plus the fresh issue when the document states both.
- **Financial statements.** An Indian GAAP balance sheet that closes each side with a bare "Total" or "T O T A L": the totals that are equal on both sides in every period are total assets and total equity and liabilities, and total equity is share capital plus reserves where no line prints it. Also: an Ind AS sub-heading printed on the line of its first item ("Financial Liabilities Borrowings"); a label that wraps over several lines between two lines of figures ("Cash flows from" ... "operating activities"), which split one table into two; column headings read as one run over several columns ("September 30, 2026 September 30, 2025"); dates written "30.09.2026"; KPI labels that carry their definition ("EBITDA Margin as a percentage of Total Income"); and "Total Non-Current Assets", which is no longer taken for total assets.
- **Issue details.** Allocation percentages under Regulation 6(2) (not less than 75% to QIBs, not more than 15% and 10% to the others); a rating agency named only by the prefix of its rating ("IND BBB+/Stable" is India Ratings and Research); the registrar's name, which a cover-table column could carry into the lead managers; the market maker named in an SME prospectus; two more wordings of the anchor bidding date; the industry P/E under "Industry Peer Group P/E ratio"; and the promoters' shareholding total under a numbered heading, skipping a share build-up table with no percentage column.
- **Scanned advertisements and letters.** The OCR change in section 11, and rules for what OCR still gets wrong: the rupee sign read as a digit ("3181 TO 3191" for ₹181 to ₹191, repaired only when the floor and cap then equal the multiples of the face value printed in the same advertisement), a space read after a separator ("6,23,50, 956"), bars read between the figures of a total row, and two more wordings of the P/E and market capitalisation sentences. Where the same advertisement is read in several newspapers, a reading that differs by one digit from a figure that two or more other newspapers read the same way is set aside as a misread, with the reason shown. Readings further apart stay a disagreement for the reviewer.

After the fixes the three cases score 217 of 219 (99.1%): Foodlink 71 of 71, Mahanadi Coalfields 75 of 76 and Watrana 71 of 72, with none wrong, no disagreement left and no price-dependent value wrong. The two missing values are anchor investor counts on scanned allocation letters. On Mahanadi Coalfields' letter, 31 rows could be checked by arithmetic and they add up to 9,25,22,357 of the 16,87,68,255 shares allocated, so the engine states neither the table nor the count and quotes that in the exception; Watrana's allocation table, on page 2 of its scanned letter, is not read at all. With all the fixes in, Tonbo is still at 102/102 and the three earlier cases at 214 of 215, so across the six IPOs not used to build the engine the score is 431 of 434 (99.3%), none wrong. As in rounds A and B, the after-fix score shows the fixes work on these documents; the first run (56.6%) is the estimate for the next new IPO.

Round E, also on 8 December 2026, tested that estimate on new data only: three more IPOs that played no part in building or tuning the engine, run once after all the fixes above, with nothing changed afterwards. They are Matangi Rubber and Swara Baby Products (Mainboard) and A J Packaging (SME on NSE Emerge, with a market maker). Their documents (18 archives, 88 MB) came from NSE's public archive, and their 223 gold values were written from the pages before the first run. The first run found 129 of 223 (57.8%), with 4 values wrong while presented as reliable, 7 left as disagreements between sources and 83 missing. The 5 values that depend on the final price (Swara's offer is sized in rupees) were all stated at the cap or left out, none wrong. So the first-run estimate held (56.6% in round D, 57.8% here), with a wide spread between issuers: 25.3%, 97.2% and 53.2%. What failed, and the general cause (none fixed yet):

- **Page numbers.** Matangi's RHP prints its page numbers as "Page | 92". The reader does not know that form, so no printed page number was mapped, the contents list could not be placed, and no section was found. Every reader that looks inside a section found nothing: financial statements, KPIs, basis for the offer price, capital structure and the promoters' holding. That accounts for most of the 44 prospectus values it missed.
- **A text layer that is not text.** Matangi's English price band advertisement is a picture. Its text layer holds only the page header and a rule drawn with the letter "b" 600 times, which counts as text, so the page was never read by OCR. Its 6 values (offer size, P/E and market capitalisation, each at the cap and the floor) then rested on the Hindi edition alone.
- **Hindi OCR of figures.** Matangi's Hindi advertisement is read with Hindi and English OCR, which takes the rupee sign for the Devanagari letter "र" and loses the digit after it: "₹163" became "र63", and the P/E of 15.73 and 16.60 became 5.73 and 6.60. With the English advertisement unread these were the only readings, so both P/E values were stated wrong. English OCR reads the same page correctly (section 11).
- **The wrong row of an advertisement table.** A J Packaging's offer size was taken from the offer for sale row (₹450.00 lakh at the cap, ₹437.50 lakh at the floor) instead of the total row (₹5,400.00 and ₹5,250.00 lakh). The three newspapers agree, so both values were stated wrong as reliable.
- **A peer comparison table.** A J Packaging's RHP sets its KPIs beside three listed peers' in one table, three years each. Those rows were read as the company's own figures, which left profit after tax for three years, EBITDA, ROE and ROCE as disagreements (ROE and ROCE with the right value among the readings). Its cover's "₹ [●] Lakh" was also read as a fresh issue of 0 shares, beside the right 27,50,000.
- **New wordings.** Both scanned anchor allocation letters were read by OCR with most figures right, but no anchor value was taken from them (12 values): they write "Anchor Investor offer price Rs. 180 per share" and dates as "30.11.2026". Also not known yet: A J Packaging's P/E sentence ("THE PRICE TO EARNING RATIO ... AT THE FLOOR PRICE (₹175) IS 17.16 TIMES"), its "Post-Issue Market Capitalization" row, its basis for offer price (one "Basic and Diluted" EPS column, "Industry Average – Packaging"), its market maker "R.K. Stockholding (P) Limited", and, for Swara, an anchor bidding date set over three lines and "Profit for the year / period margin".

Swara shows the engine on a layout like the ones it was built on: 69 of 71, none wrong, including all 6 values on its scanned advertisement. These faults are general, and fixing them follows the four steps above; after that the three IPOs become development data, and the next first run is again the estimate.

Reports: [round A first run](holdout/round-a-first-run.md), [round A after fixes](holdout/round-a-after-fixes.md), [round B first run](holdout/round-b-first-run.md), [round B after fixes](holdout/round-b-after-fixes.md), [round C tables, first reading](holdout/round-c-tables-first-run.md), [round C tables, after fixes](holdout/round-c-tables-after-fixes.md), [round D first run](holdout/round-d-first-run.md), [round D after fixes](holdout/round-d-after-fixes.md), [round E first run](holdout/round-e-first-run.md).

## 9. The case built again in the browser

The reference case was built again in the web app (New case) from the same 14 files, with parsing and OCR in the browser, in about 4.5 minutes with the tab in view (6.5 minutes with it in the background). It gave the same figures as the command line: 99.3% of mandatory fields, 323 values (212 validated), 44/44 issuer figures, 129 of 141 calculations, 34/34 cross-checks, 15 of 16 sections and the same policy outcome (R6 breach, R7 conditional). It opens with 18 open exceptions instead of 16, as a new case should: the four public snapshots wait for a reviewer's approval (in place of the four post-dated data notices that approved snapshots raise), and the industry classification, with the exposure looked up from it, waits for the analyst's confirmation. The reference case file carries those approvals.

## 10. Values printed but not read

The gold sets check chosen values. A value outside them can be printed in a document and still be left empty, and the only sign is a "missing" exception or a calculation refused for a missing input. So, after the rounds above, the values the four cases had left empty were looked up in their documents by hand. Where a document prints one, the reader was fixed in general code, under the rules of section 8: no value or page number for one case, Tonbo still at 102/102, and no holdout score lower.

| Printed, but not read | What the reader does now | Values filled |
|---|---|---|
| Net asset value per share for the earlier years, in the accounting ratios table under "Other Financial Information" | Reads that table for every period the financial statements report. A table with two such rows whose labels do not say which one to use (before and after a bonus issue) is left to the analyst, with a note on the field. | 8 (Tonbo 2, Crystal 3, EAAA 3) |
| Total borrowings in the capitalisation statement | Reads the figure before the offer, dated by its column heading or by the opening sentence ("capitalisation as at June 30, 2026"), and only for a period the statements report. The "as adjusted for the offer" column and the ratio rows are not read. | 3 (Tonbo, Crystal, Maxwell); EAAA's figure is now confirmed by a second page |
| A caption with no figure of its own and its lines printed under it: "(b) Trade Payables" with "- Due to Micro and Small Enterprises" and "- Due to Others", or "Exceptional items (IV)" with one line under it | Adds up the lines under the caption, marked as derived, with slightly lower confidence and a note naming the caption. Under a numbered caption only dashed sub-lines count, so the next numbered caption is never added in. | 9 (EAAA 5, Maxwell 4) |
| An SME balance sheet that closes each section with a bare "Total" | Reads that "Total" only when the lines above it, back to the previous total, add up to it. | 16 (Maxwell: current and non-current assets and liabilities) |
| Other wording: "Net cash (used in)/generated from investment activities", "Closing Balance of Cash and Bank Balances", and singular or plural forms ("Exceptional Item", "Cost of Material Consumed", "Change in Inventories", "Property, Plant and Equipments", "Profit before exceptional item") | Added to the label rules; singular and plural forms count as the same word. | 33 (Crystal 4, EAAA 5, Maxwell 24) |

That is 69 values: Tonbo 3, Crystal 8, EAAA 13 and Maxwell 45, each checked by hand against its page. With them, 16 cross-checks that had no inputs now run, and all pass (Crystal's profit before tax in four periods; Maxwell's assets, liabilities and profit before tax in four periods), and 81 calculations that were refused for a missing input now run (Crystal 25, Maxwell 56). The scores did not move: Tonbo 102/102 and the holdout 214 of 215. None of these fields had a gold value, which is also why the earlier rounds did not show them.

More calculations also brought up 10 differences from figures the issuers report: Crystal's EBITDA and EBITDA margin for FY2025 (₹315.10 crore calculated, ₹315.28 crore reported) and its ROCE in all four periods, and Maxwell's ROCE in all four periods. They are listed as exceptions for a person to check, not adjusted. Issuers define such measures in their own way (Maxwell's RHP, for example, defines capital employed as tangible net worth plus total debt plus deferred tax liability), so for growth, margin, return, leverage, liquidity and efficiency measures the exception now says that the issuer may define the measure differently and gives the formula VeriIPO used. The formula labels no longer say "(issuer definition)": they are VeriIPO's own formulas.

When a reader sees a value but does not use it (a total row it cannot read, an amount where a share count was expected, a table with two candidate rows), the missing-field exception now quotes the reader's note, so the analyst knows where to look. For example, Crystal's anchor allocation exceptions say that the total row on page 2 of the allocation letter could not be read.

Three price band advertisements in regional papers were registered but not read: Tonbo's in Vishwavani (Kannada), EAAA's in Navshakti (Marathi) and Maxwell's in Financial Express Gujarati. No OCR data for these languages was bundled, so their scanned pages were not read at all. The page images show that all three print the advertisement in English under the paper's own masthead (so does Jansatta, the Hindi edition). Kannada OCR data (1.9 MB) is now bundled, and the Kannada edition is read with Kannada and English OCR. A regional edition with no data for its language is now read with English OCR; text in the regional script is still not read. Vishwavani gives 19 readings, Navshakti 15 and Financial Express Gujarati 3 (OCR read its rupee signs as "X", and its P/E sentence uses a wording the reader does not know yet; these values are read from other documents). Every figure and date agrees with the other sources and was checked on its page. No value changed and no exception was added; the values gain one more agreeing source, and the scores did not move.

## 11. OCR reading accuracy

Scanned pages (anchor allocation letters, newspaper advertisements, the policy extract) are read by Tesseract. Until round D, Tesseract.js ran with its default page segmentation, which reads a whole page as one uniform block of text. On a letter or an advertisement, table rules and column gaps then end up inside the text lines, and figures are misread ("7,85,304" as "7.85304", "9.24%" as "924%") or dropped.

To measure it, every figure on six scanned pages from four IPOs was written down by hand from the page image: Crystal's and Foodlink's anchor allocation letters, both pages of Watrana's, Foodlink's price band advertisement and Mahanadi Coalfields' advertisement in Financial Express. That is 241 figures. Each page segmentation mode was scored on how many of them it read exactly.

| Tesseract page segmentation mode | Figures read exactly | Time for the six pages |
|---|---|---|
| 6, one uniform block of text (the library default, used until round D) | 183 of 241 (75.9%) | 28 s |
| 3, automatic page layout | 217 (90.0%) | 27 s |
| **4, one column of text of variable sizes (used now)** | **222 (92.1%)** | 27 s |
| 11, sparse text | 225 (93.4%) | 29 s |
| 3 and 4 with the page rendered at 4,500 pixels wide instead of 2,600 | 219 and 221 | 35 s |

Mode 11 read three more figures, but it breaks sentences into pieces, and the readers of anchor letters and advertisements work on sentences (the allocation date and price in a letter, the P/E and market capitalisation in an advertisement). So mode 4 is used, in the browser and on the command line alike (`src/engine/ocr/settings.ts`). A higher resolution did not help.

Two faults in how OCR words become lines were fixed at the same time. Tesseract sometimes reads part of a line a second time as a line of its own (the descenders of "Capital market exposure" came back as "P P P p", and were merged into the text as "CapitalP market"); a word lying mostly inside a larger word of another line is now dropped. And words whose boxes touch ("of" ending where "net" starts) were joined without a space; the space now goes just before the next word.

The 241 figures were also used to choose the mode, so 92.1% is measured on the pages it was chosen on. The end-to-end measure is the gold values: every case was parsed again with mode 4, Tonbo stayed at 102/102, and the six cases of section 8 are at 431 of 434.

**On new scanned pages (round E).** To test the mode on pages that played no part in choosing it, every figure on ten scanned pages of the three round E IPOs was written down by hand from the page images before any OCR run. The pages are the anchor allocation letters of Matangi Rubber (one page) and A J Packaging (two pages), and seven price band advertisements: Swara Baby Products in Financial Express and Naidunia, Matangi Rubber in English and Hindi, and A J Packaging in Financial Express, Jansatta and Mana Telangana. That is 762 figures. Raw Tesseract, English data, each page rendered 2,600 pixels wide, as in the table above:

| Pages | Figures | Mode 6 (old default) | Mode 4 (used now) | Mode 3 | Mode 11 |
|---|---|---|---|---|---|
| All ten | 762 | 426 (55.9%) | **520 (68.2%)** | 543 (71.3%) | 591 (77.6%) |
| Anchor letters (3 pages) | 65 | 45 | 52 | 54 | 57 |
| Swara advertisements (2) | 104 | 51 | 87 | 88 | 88 |
| Matangi advertisements (2) | 140 | 76 | 131 | 124 | 132 |
| A J Packaging advertisements (3) | 453 | 254 | 250 | 277 | 314 |
| The seven pages without A J Packaging's advertisements | 309 | 172 (55.7%) | 270 (87.4%) | 266 (86.1%) | 277 (89.6%) |
| Time for the ten pages | | 87 s | 90 s | 92 s | 100 s |

On new pages mode 4 read 68.2% of the figures, against 92.1% on the pages it was chosen on, and still well above the old default (55.9%). Modes 3 and 11 read more. Most of the gap is A J Packaging's three advertisements, scanned at 1,500 pixels across a whole newspaper page (Tesseract estimates 203 to 222 dots per inch, against 295 to 416 for the other pages): mode 4 read 250 of their 453 figures (55.2%). On the other seven pages it read 270 of 309 (87.4%), more than mode 3 and fewer than mode 11. The commonest error is the rupee sign read as a digit joined to the figure ("₹5,000.00" as "75,000.00", "₹10.00" as "310.00", "₹105" as "3105"), then a lost decimal point ("2.13" as "213").

What the engine itself read is lower again, because of two faults of round E (section 8) that raw OCR does not have. Matangi's English advertisement was never sent to OCR (its text layer holds only a header and a rule drawn with letters), and the two Hindi editions are read with Hindi and English data, which loses figures after the rupee sign. The engine's page text holds 357 of the 762 figures (46.9%): 0 of 70 on Matangi's English advertisement (66 by raw OCR in mode 4), 23 of 70 on its Hindi one (65 with English data) and 28 of 151 on Jansatta (83 with English data). On the other seven pages it matches raw OCR exactly.

The mode was not changed on these pages. They are test data now, and a setting chosen on them would need other new pages to be measured.

## What is not measured here

- More IPOs. Ten cases (seven Mainboard, three SME) are a small sample, and on their first runs the nine not used to build the engine found between 23.6% and 97.2% of their hand-checked values (56.6% and 57.8% for rounds D and E, both run after all the earlier fixes; section 8). A new issuer's layout can still break a pattern, as Matangi Rubber's page numbers did. Such a field mostly shows up as missing, with an exception; on the first runs, 16 of 657 values were wrong.
- OCR on other scans. The OCR readings here are checked against the page images, and readings below 0.9 confidence that disagree with a stronger source are set aside. The page segmentation mode was chosen on six scanned pages, where it read 92.1% of the figures, and tested on ten new ones, where it read 68.2% (section 11). Poorer scans read worse, and give more "low confidence" exceptions.
- The time estimate is not a measured study.
- The optional language model features beyond 18 requests on the reference case, run at effort medium and at effort max, and 53 on the three IPOs of round E, run at effort max only: 45 passed, and no wrong value got through the checks (section 7). The checks catch a quote that is not on its page and a figure, scale or date that is not in the quote; they cannot tell whether an answer is complete, and a model can cite differently from one run to the next.
