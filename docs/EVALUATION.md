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

The gold set also records one known OCR misread. The Jansatta (Hindi) advertisement prints the offer size at the floor price as ₹8,094.83 million, and OCR reads it as 8,084.83. The page image confirms 8,094.83. The test expects that reading to be set aside as a misread, because the Financial Express and Vishwavani editions both read 8,094.83. It must not become a conflict, and it must not be used. Until round E's fixes the recorded misread was Jansatta's average peer P/E, 81.62 read as 8.62 by Hindi OCR; the Hindi edition is now read with English OCR, which reads 81.62 (section 11).

The Kannada edition (Vishwavani) is read with Kannada and English OCR; the advertisement in it is printed in English. It prints the same P/E at the cap and floor (78.83 and 74.89), the same offer size at the cap and floor and the same market capitalisation at the cap, all checked on the page image. Where its OCR reading of one of these figures has a higher confidence than the Financial Express reading, the value cites the Vishwavani page, so the gold entries of these five values list it as an accepted alternative.

**Result: 102/102 values read correctly, 102/102 citing the expected page.**

Coverage beyond the gold set is reported from the whole field catalogue: 350 fields, 331 applicable, 323 with a value, 247 confirmed: 26 by sources that do not depend on each other, the others by the same figure in a second place of the issuer's own documents (internal consistency) or by a cross-check that adds up. Missing: 1 critical field (post-issue promoter holding, not stated in the documents; a calculation is offered, not filled in) and 1 non-critical field (the outstanding litigation summary). Mandatory coverage is 99.3%.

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

The language model features are not part of the six targets: no number in the results above comes from a model. Their checks are tested in `tests/ai.test.ts` (43 tests):

- **The checks themselves**, on fixed text: a quoted passage is found on its page even with different line breaks, dashes, quotes or letter case, and a passage that is not there is rejected; figures compare by value (1,21,74,046 equals 12,174,046), labels such as FY2026 or S1 are not figures, and a figure no source contains is flagged; dates in the forms Indian offer documents use; the scale of an amount; and a price band in OCR text with the rupee sign read as a digit, read as the advertisement reader reads it (round E's fixes, below).
- **The data boundary.** The page file of the reference case holds public documents only, documents taken out of a case are not searched, and a request sends no internal document. Sections that use internal data, and the summary, policy, exceptions and recommendation sections, are never drafted. Narrative a person wrote is not sent.
- **The model calls**, with the real Anthropic SDK against a local stand-in for the Messages API that streams replies with citations, as the API does. The tests use the real public pages of the case. A correct cited answer passes; a quote that is not on its page, a figure not in any quote, and an answer with no citation fail. *Find with AI* proposes the FY2024 net asset value per share (₹45.77, RHP page 409 or 433; the extractors now read this value themselves, section 10, so the test empties the field first) and FY2025 borrowings (₹781.35 million, converted to rupees); the same answer with the scale given as crore, a figure not in the quote, a date not in the quote, and NOT FOUND are all refused. A value whose passage is cited on the "where" line instead of the value line is accepted, with that passage listed first; an answer that cites nothing is refused. A draft with a figure that is not in the section is flagged. Errors (refusal, cut-off answer, wrong key, unknown model, bad request, stop) come back as plain messages, and a server-side fallback is reported with the model that answered.
- **The page search**, on a synthetic prospectus modelled on round E's: for a missing share count it sends the capital structure page, which states the share capital "before the Offer" and never says "pre-issue", ahead of eight pages that print "pre-Issue Equity Shares".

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
- **Citations that do not carry the value: four right values refused.** The check accepted a value only if a passage cited on its value line contained it. Matangi's offer opening date (1 December 2026) and Swara's upper end of the price band (₹111) were cited on the "where" line instead, in passages that contain them (Matangi's RHP passage reads "being December 01, 2026"; an earlier version of this page said Matangi's passages lacked the date, which was wrong). A J Packaging's peer average P/E (34.17) cited a passage without the figure, and its anchor price (₹180) cited nothing.
- **The price band read from OCR text: two answers refused.** Swara: the model answered ₹105 to ₹111 and said that the text of the scanned advertisement shows the rupee sign as a 3. The passage it cited reads "PRICE BAND: 3105 TO 111", so 105 is in no quote and the answer is not verified. The extractors repair this misread when the multiples of the face value printed in the same advertisement confirm it (section 8, round D); the check compares figures as they stand in the page text. A J Packaging: the search sent the Hindi edition, whose OCR text reads "PRICE BAND: र75 TO ¥480", and not the English one. The model gave ₹175 to ₹180 as its reading of damaged text, said it could not copy the band as printed, and asked for a clean copy of the advertisement. Both refusals are on the safe side: a reviewer opens the page.
- **Matangi, valuation section: not drafted.** Its calculation of the P/E against the peer average lacks an input (the P/E at the cap price was not read), and an input the engine cannot place counts as internal, so the section is treated as internal and never sent.

**After round E's fixes.** The misses were then fixed in general code, with round E's extraction faults (section 8), each with a test that fails on the code before it:

- *Find with AI* takes every passage the answer cites, the value line's first. Each must be on its page, and the value must be in one of them. The passage that holds the value is listed first, so the app records its page with the value. The scale of an amount is still read only from the pages of the value line's passages and of the passage the value is in, never from another page the answer happens to cite.
- The figure check reads a price band in OCR text as the advertisement reader does (the same code, `src/engine/util/priceBand.ts`). "PRICE BAND: 3105 TO 111" is not a legal band as printed and is legal without the leading "3", so it supports 105 and 111; "3105 TO 3111" supports them only when the floor and cap, as multiples of the face value printed on the same page, fit the band without the leading digits.
- The descriptions of the share counts before and after the offer now use the words of the capital structure chapter ("the issued, subscribed and paid-up share capital before the offer"), which the page search for a missing value looks for. Across the ten cases, 16 of the 17 searches for these two fields now send a page that prints the value, against 7 before. The one miss is Mahanadi Coalfields' count after the offer, whose hand-checked page is its advertisement.
- Ranking an English edition of an advertisement before a regional one was tried and dropped. Since Hindi editions are read with English OCR (section 11), A J Packaging's Jansatta page reads "PRICE BAND: 175 TO 180", while its English edition has no readable band line and Swara's English edition reads "3105 TO 3111".

The 53 saved replies were then scored again with the changed checks (`--resume`, no request sent). The replies cite pages by their place in the request, so they were scored on a copy of the code at the commit of the run, with only the checks changed, to give them the page texts they were sent. 48 of the 53 pass (45 before), and nothing that passed before fails. The three that now pass: Matangi's opening date and Swara's upper end of the price band (citations on the "where" line), and Swara's answer on the price band (the repaired band). The 18 replies of the reference case at effort max still pass 18 of 18.

Five still failed when scored again. Matangi's and Swara's shares before the offer were not found because the search had not sent the capital structure page; the changed search sends it. A J Packaging's answer on the price band cited the Hindi page as its old OCR text read it ("र75 TO ¥480"); English OCR now reads it correctly. A J Packaging's anchor price (nothing cited) and peer average P/E (the cited passage lacks 34.17) stayed refused, rightly: the checks must not accept a value they cannot trace to a passage.

**The five sent again, 8 December 2026.** A new option, `--item <task:item>`, sends only the requests named, such as `--item find:cap.preIssueShares` or `--item "ask:price band"`; each must name exactly one request of the run. The five were sent again at effort max, with the code after round E's fixes, on a new key. Four pass:

- Matangi's shares before the offer (2,28,55,450): the search sent the capital structure page, and the model cited the row that prints the count.
- A J Packaging's answer on the price band (₹175 to ₹180): the model cited the Jansatta page as English OCR now reads it.
- A J Packaging's anchor price (180) and peer average P/E (34.17): this time the model cited the passage with the value on the value line. In the first run it cited nothing for the anchor price, and for the P/E a passage without 34.17. That is a reminder that a model cites differently from one run to the next.

Swara's shares before the offer came back with the right value (244,284,747) and named the right page in words (page 113, the capital structure table), but with no citation at all, so the check refused it, as it should: a value is proposed only when it can be traced to a cited passage. The five requests cost US$1.00 at list prices, and the Console balance fell by the same amount. Reports, with the replies beside them: [Matangi Rubber](live-model-check-new-ipos-after-fixes/matangi-max-rerun.md), [Swara Baby Products](live-model-check-new-ipos-after-fixes/swara-max-rerun.md), [A J Packaging](live-model-check-new-ipos-after-fixes/ajpack-max-rerun.md).

The run was cut short once. The Mac went to sleep with its lid closed at 14:15, during Swara's sixth request, and stayed asleep until 17:41. Swara's other 13 requests and A J Packaging's first failed with no connection, and the key, made to last three hours, expired in the meantime. Those reports are kept as they were ([Swara](live-model-check-new-ipos/swara-max-first-run.md), [A J Packaging](live-model-check-new-ipos/ajpack-max-first-run.md)). A new option, `--resume <replies file>`, finished the run with a new key: Swara's five replies were scored again from the saved file, which gives the same five rows as the first report, and only the requests that had no reply were sent. The Console shows US$6.34 spent on the first key, against US$5.32 for the replies received; the difference is most likely requests the server answered after the Mac had gone to sleep, whose replies never arrived. So the three IPOs cost about US$12.90 in all: US$11.91 for the replies scored and about US$1 lost to the interruption.

## 8. IPOs not used to build the engine

The gold set above comes from the case the engine was built on, so it cannot show how VeriIPO does on a new IPO. Fifteen more IPOs were used for that, in six rounds of gold values (A, B, D, E, F and G; round C checked tables). Each round followed the four steps below. Round E's fixes came after its first run and the live model check on its three IPOs (section 7). Round F was run on an engine frozen beforehand, and compared the engine before and after the changes taken from published research (section 12):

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
| E | Matangi Rubber | Mainboard | 75 | 19 correct (25.3%), 2 wrong, 54 missing | 75 correct (100%) |
| E | Swara Baby Products | Mainboard | 71 | 69 correct (97.2%), 2 missing | 71 correct (100%) |
| E | A J Packaging | SME | 77 | 41 correct (53.2%), 2 wrong, 7 disagree, 27 missing | 77 correct (100%) |
| F | Social Worth Technologies (FIBE) | Mainboard | 66 | 59 correct (89.4%), 1 wrong, 2 disagree, 4 missing | 66 correct (100%) |
| F | Lalbaba Engineering | Mainboard | 70 | 47 correct (67.1%), 1 disagree, 22 missing | 69 correct (98.6%), 1 missing |
| F | Atomberg Technologies | Mainboard | 65 | 60 correct (92.3%), 1 disagree, 4 missing | 65 correct (100%) |
| G | Veritas Finance | Mainboard | 65 | 62 correct (95.4%), 3 missing | 65 correct (100%) |
| G | Aditya Creative Ornaments | SME | 75 | 43 correct (57.3%), 32 missing | 75 correct (100%) |
| G | Mehta Hitech Industries | Mainboard | 75 | 63 correct (84.0%), 12 missing | 75 correct (100%) |

What the first runs showed: the extractors found the standard SEBI sections, but wording and layout differ more between issuers than the Tonbo case suggested. Examples: rating text in a different place, a table split across pages with no header on the second page, a combined "Basic/ Diluted EPS" row, a total row garbled by OCR, an SME issue with a market maker portion and no OFS, and dates written "March 31,2026". Most failures were missing values, which the engine reports as exceptions. Seven values were wrong on a first run; none is wrong after the fixes.

Round B is the better test of the round-A fixes: Maxwell was run after them and still found only 42.6% on its first run, mostly because an SME prospectus is laid out differently. After its own fixes it is development data too. So the first-run figures, not the after-fix ones, are the estimate for a new IPO.

Round C covered what the gold values cannot: tables. A table with the right totals and the wrong rows passes every automatic check, so each of the 20 tables of the four cases (selling shareholders, use of fresh issue proceeds, listed peers, anchor allocations, risk factors) was compared row by row with its page before any change. On that first reading 8 were right, 4 wrong while presented as reliable (a Tonbo cost of acquisition matched to the wrong seller, peer figures under the wrong headings for Crystal and EAAA, and EAAA's anchor names and categories), 7 missing and 1 with the wrong status. After general fixes 18 are right, Maxwell's anchor table (read from a scan, every row checked by arithmetic) is marked for a person to confirm 3 of its 9 names, and Crystal's scanned anchor table is still not stated because the rows that read add up to only 46,15,177 of the 49,98,708 shares. The same rounds brought Maxwell's anchor investor count, its last missing gold value, to 68 of 68. Two inconsistencies inside the documents are shown as exceptions and not corrected: one printed P/E in EAAA's peer table, and Maxwell's industry P/E, which matches none of the peers its RHP lists on the next page.

Round D, on 8 December 2026, repeated the test after all the fixes above, on three IPOs not used to build the engine: Foodlink F&B Holdings (India) and Mahanadi Coalfields (Mainboard) and Watrana Rentals (SME). Their 219 gold values were written from the pages before the first run. The first run found 124 (56.6%), with 5 values wrong while presented as reliable, 7 left as disagreements between sources and 83 missing. One price-dependent value was also wrong: Foodlink's cover prints "Fresh Issue of up to [●] Equity Shares", and the reader stated zero new shares. So the earlier fixes carried over only in part (Foodlink 87.3%, Watrana 23.6%). What failed, and the general rule now in the code:

- **Document layout.** Watrana's prospectus heads its contents page "Table of Content" and writes its section titles as "SECTION - III INTRODUCTION". No section was found, so every reader that looks inside a section found nothing (11 of its 58 prospectus values). Both forms are now read. Its cover table wraps each cell over several lines ("Fresh Issue of up to" / "49,02,000 Equity Shares"), which is now read down the column, and it leaves the post-issue share count blank, which is now the pre-issue count plus the fresh issue when the document states both.
- **Financial statements.** An Indian GAAP balance sheet that closes each side with a bare "Total" or "T O T A L": the totals that are equal on both sides in every period are total assets and total equity and liabilities, and total equity is share capital plus reserves where no line prints it. Also: an Ind AS sub-heading printed on the line of its first item ("Financial Liabilities Borrowings"); a label that wraps over several lines between two lines of figures ("Cash flows from" ... "operating activities"), which split one table into two; column headings read as one run over several columns ("September 30, 2026 September 30, 2025"); dates written "30.09.2026"; KPI labels that carry their definition ("EBITDA Margin as a percentage of Total Income"); and "Total Non-Current Assets", which is no longer taken for total assets.
- **Issue details.** Allocation percentages under Regulation 6(2) (not less than 75% to QIBs, not more than 15% and 10% to the others); a rating agency named only by the prefix of its rating ("IND BBB+/Stable" is India Ratings and Research); the registrar's name, which a cover-table column could carry into the lead managers; the market maker named in an SME prospectus; two more wordings of the anchor bidding date; the industry P/E under "Industry Peer Group P/E ratio"; and the promoters' shareholding total under a numbered heading, skipping a share build-up table with no percentage column.
- **Scanned advertisements and letters.** The OCR change in section 11, and rules for what OCR still gets wrong: the rupee sign read as a digit ("3181 TO 3191" for ₹181 to ₹191, repaired only when the floor and cap then equal the multiples of the face value printed in the same advertisement), a space read after a separator ("6,23,50, 956"), bars read between the figures of a total row, and two more wordings of the P/E and market capitalisation sentences. Where the same advertisement is read in several newspapers, a reading that differs by one digit from a figure that two or more other newspapers read the same way is set aside as a misread, with the reason shown. Readings further apart stay a disagreement for the reviewer.

After the fixes the three cases score 217 of 219 (99.1%): Foodlink 71 of 71, Mahanadi Coalfields 75 of 76 and Watrana 71 of 72, with none wrong, no disagreement left and no price-dependent value wrong. The two missing values are anchor investor counts on scanned allocation letters. On Mahanadi Coalfields' letter, 31 rows could be checked by arithmetic and they add up to 9,25,22,357 of the 16,87,68,255 shares allocated, so the engine states neither the table nor the count and quotes that in the exception; Watrana's allocation table, on page 2 of its scanned letter, is not read at all. With all the fixes in, Tonbo is still at 102/102 and the three earlier cases at 214 of 215, so across the six IPOs not used to build the engine the score is 431 of 434 (99.3%), none wrong. As in rounds A and B, the after-fix score shows the fixes work on these documents; the first run (56.6%) is the estimate for the next new IPO.

Round E, also on 8 December 2026, tested that estimate on new data only: three more IPOs that played no part in building or tuning the engine, run once after all the fixes above, and fixed only after that first run had been kept. They are Matangi Rubber and Swara Baby Products (Mainboard) and A J Packaging (SME on NSE Emerge, with a market maker). Their documents (18 archives, 88 MB) came from NSE's public archive, and their 223 gold values were written from the pages before the first run. The first run found 129 of 223 (57.8%), with 4 values wrong while presented as reliable, 7 left as disagreements between sources and 83 missing. The 5 values that depend on the final price (Swara's offer is sized in rupees) were all stated at the cap or left out, none wrong. So the first-run estimate held (56.6% in round D, 57.8% here), with a wide spread between issuers: 25.3%, 97.2% and 53.2%. What failed, and the general rule now in the code:

- **Page numbers.** Matangi's RHP prints its page numbers as "Page | 92". The reader did not know that form, so no printed page number was mapped, the contents list could not be placed, and no section was found. Every reader that looks inside a section found nothing: financial statements, KPIs, basis for the offer price, capital structure and the promoters' holding. That accounted for most of the 44 prospectus values it missed. Page numbers are now also read as "Page | 92", "Page: 92", "P a g e | 92", "92 | Page" and "Page 92 / 400", and a cached parse takes the new reading without being parsed again.
- **A text layer that is not text.** Matangi's English price band advertisement is a picture. Its text layer holds only the page header and a rule drawn with the letter "b" 600 times, which counted as text, so the page was never read by OCR. Its 6 values (offer size, P/E and market capitalisation, each at the cap and the floor) then rested on the Hindi edition alone. A run of one repeated character now counts once when deciding whether a text layer can be read, so such a page goes to OCR, and a cached page that would now go to OCR is parsed again.
- **Hindi OCR of figures.** Matangi's Hindi advertisement was read with Hindi and English OCR, which takes the rupee sign for the Devanagari letter "र" and loses the digit after it: "₹163" became "र63", and the P/E of 15.73 and 16.60 became 5.73 and 6.60. With the English advertisement unread these were the only readings, so both P/E values were stated wrong. Hindi dailies print the advertisement in English as a rule, so Hindi editions are now read with English OCR, which reads these pages correctly (section 11); text in Devanagari is not read, and no reader used it. On Tonbo's Jansatta edition the change brought up two more OCR patterns, now read as well: a space for the last separator of a share count ("57,282 100" for "57,282,100", which had been taken apart for an amount of ₹100.40 million, a false conflict on the market capitalisation), and a space after the decimal point of the cap price ("2700. 00"). A listing sentence that OCR cut short ("LISTED ON THE MAIN BOARD OF BE") no longer hides a later one that names the exchanges.
- **The wrong row of an advertisement table.** A J Packaging's offer size was taken from the offer for sale row (₹450.00 lakh at the cap, ₹437.50 lakh at the floor) instead of the total row (₹5,400.00 and ₹5,250.00 lakh). The three newspapers agree, so both values were stated wrong as reliable. A part row (fresh issue or offer for sale) is now taken for the whole offer only when the advertisement names no other part, and a total row is read when its amounts are printed without separators ("5250.00").
- **A peer comparison table.** A J Packaging's RHP sets its KPIs beside three listed peers' in one table, three years each. Those rows were read as the company's own figures, which left profit after tax for three years, EBITDA, ROE and ROCE as disagreements (ROE and ROCE with the right value among the readings). A KPI table that gives the same period in several columns, one per company, is now taken for a comparison with listed peers and not read as the company's own. Its cover's "₹ [●] Lakh" was also read as a fresh issue of 0 shares, beside the right 27,50,000; under a "Fresh Issue Size" heading the share count is now read from the cell that states it ("Up to 27,50,000 Equity Shares").
- **New wordings.** Both scanned anchor allocation letters were read by OCR with most figures right, but no anchor value was taken from them (12 values): they write "Anchor Investor offer price Rs. 180 per share" and dates as "30.11.2026". Also unknown were A J Packaging's P/E sentence ("THE PRICE TO EARNING RATIO ... AT THE FLOOR PRICE (₹175) IS 17.16 TIMES"), its "Post-Issue Market Capitalization" row, its basis for offer price (one "Basic and Diluted" EPS column, "Industry Average – Packaging"), its market maker "R.K. Stockholding (P) Limited", and, for Swara, an anchor bidding date set over three lines and "Profit for the year / period margin". All are read now: a letter's date as "30.11.2026" or with its month split by OCR ("Nov ember 30. 2026"), an allocation sentence that leaves out "Equity Shares", the "Anchor Investor offer price", a letter stating that no mutual fund applied (0 shares to mutual funds), the P/E at the floor and cap (never the price as a multiple of the face value), a date in the cover's programme box read from the cell beside or under its label and only when the printed weekday agrees, and the market maker on a line of its own in the definitions table.
- **Older statement captions.** Once Matangi's sections were found, its restated statements and A J Packaging's showed captions the label rules did not know: "Total Shareholder's Funds" (A J Packaging; now read as total equity, while "Total Equity & Liability" never is), an annexure line reference after a caption ("Financial Charges II.VI", "- Basic II.X", Matangi), headings numbered without a stop, cash flow totals printed without "Net", and earnings per share restated for a later bonus issue ("(post bonus)", both). A column heading wrapped over three lines, with one word printed between two columns ("For the period" / "ended 30th June," / "2026"), now gives its period, and a day with no month is never taken for a 31 March year end.

Swara showed the engine on a layout like the ones it was built on: 69 of 71 on its first run, none wrong, including all 6 values on its scanned advertisement.

After the fixes the three cases score 223 of 223: Matangi 75 of 75, Swara 71 of 71 and A J Packaging 77 of 77, with none wrong, no disagreement left and no price-dependent value wrong. Each fix has a test that fails on the code before it. With all the fixes in, Tonbo is still at 102/102 and the six earlier cases at 431 of 434, so across the nine IPOs not used to build the engine the score is 654 of 657 (99.5%), none wrong. Round E's three IPOs are now development data like the others, and its first run (57.8%) is the estimate for the next new IPO.

Round F, on 13 December 2026, was the first round run on an engine frozen beforehand. The four changes taken from published research (section 12) were committed first (`fb68133`). Only then were three IPOs picked, by a rule fixed before any file was opened: the first three of the four Mainboard IPOs open on NSE that day, in the exchange's own order. They are Social Worth Technologies (the lender FIBE), Lalbaba Engineering and Atomberg Technologies. Their documents (18 archives from NSE's public archive) had never been opened, and their 201 gold values, with 12 more that depend on the final price, were written from the pages before any run. Three engines then read them once each: the engine as it stood before the research-based changes (`767f3de`), the frozen engine, and the frozen engine with cloud OCR.

All three found the same 166 of 201 values (82.6%): FIBE 59 of 66, Lalbaba 47 of 70 and Atomberg 60 of 65, with 1 value wrong while presented as reliable, 4 left as disagreements between sources and 30 missing. Of the 159 values presented as reliable, 158 were right. None of the 12 price-dependent values was wrong. So a first run on new IPOs went from 56.6% (round D) and 57.8% (round E) to 82.6%: that is what the general fixes of the earlier rounds carried over. The research-based changes did not move it, because no miss came from the OCR reading of a page or from page search (section 12 gives what those changes did improve). What failed, and the general rule now in the code:

- **A year line shared with other headings (Lalbaba, 8 balance sheet values).** Its restated balance sheet prints "Particulars" and "Note" on the line of the years, under a line of "As at" headings, and letters its items in a column of their own ("a", then "Inventories"). The year line was read as a row of figures, so the columns had no period and nothing was taken from the table. A line of two or more years beside the headings of the label and note columns is now a column heading, and a letter or number in a cell of its own is a list marker like "(a)". "Total Non - Current liabilities", printed with spaces around the hyphen, is never taken for the total of current liabilities.
- **A sentence above a table (Lalbaba, 5 KPI values).** The sentence that introduces its KPI table ends in a line of period ends and a colon ("... March 31, 2026, March 31, 2025 and March 31, 2024:"). The line was read as column headings, and its dates went to the wrong columns. One run of text that starts in the label column, names years and ends in a colon is no longer a heading. The first version of this rule had no "names years" condition and took the group heading "Cash Flow From Operating Activities:" of Watrana's cash flow statement for such a sentence, which cost that case four values; scoring the nine earlier cases again showed it, and the rule was narrowed before anything was kept.
- **EBITDA outside the KPI table, and losses in brackets (FIBE 2 values, Atomberg 4).** For both companies the reader took no EBITDA from the KPI table, and the plain figure is also printed in the accounting ratios under "Other Financial Information". It is now read from there for the periods the KPI table gave none for, and a row labelled as an adjusted, operating or cash measure is never read as the plain one. A KPI table is read only for the periods the financial statements report. Atomberg made losses: its weighted return on net worth is printed as "(86.26%)", with the percent sign inside the bracket, which is now read as negative.
- **Basis for the offer price and capital (Lalbaba, 4 values).** The chapter is titled "Basis for the Offer Price" (with "the") and its parts are numbered in Roman capitals, so the weighted EPS and return on net worth were not found. The shares before the offer stand under a heading that does not say "before the offer".
- **Lead managers (FIBE and Lalbaba, both left as disagreements).** On FIBE's cover the cell of one name runs into the contact column, and three of the four lead managers were read. Lalbaba's cover heads the column "NAME OF THE BRLM", words that were read into the first name. Both lists disagreed with the exchange's issue information, so neither was stated. A "BRLM" heading and a name cell that straddles two columns are now read, and a list is flagged when the definitions name another number of lead managers.
- **Offer for sale (FIBE and Atomberg, both left as disagreements).** The selling shareholder table on the cover was read short: FIBE's rows added up to 36,084,400 shares where the prospectus and the advertisements state 37,340,400, and Atomberg's to 47,056,159 against the 71,225,656 of the exchange's issue information. The tables print a footnote mark raised above a name, run on to the top of the next page, and let a long name run into the type column. All three forms are now read, and a table whose rows still do not add up to the offer for sale stated on the cover gives no total. Atomberg's advertisement prints the offer for sale net of the employee reservation, on a row that changes with the price (70,980,611 shares at the floor, 70,995,148 at the cap); the figure is now taken from the sentence that states the offer, and the reservation row is read as the employee reservation.
- **Market capitalisation (FIBE, 2 values).** Its advertisement labels the row "Post Offer Market Cap".
- **Credit rating (FIBE, the one wrong value).** The page gives the ratings of the company's material subsidiary, since the company itself has none, from three agencies and at several dates: four different long-term grades in all. The first grade printed was stated, "A-", where the rating with the latest date is "A". The rating whose sentence or row carries the latest date is now taken. A page that prints several grades is flagged for review, with the grades listed, unless they stand in a table of ratings by date that has a column for the date of the offer document. The note also says when the page states that the company itself is unrated.
- **A scan with a text layer (Lalbaba's anchor letter, 5 values).** The letter is a scan to which the scanner added its own invisible text, with the words out of order. The engine saw a text layer and never sent the pages to OCR, in the app or in the cloud. A page that is one image with all of its text drawn invisibly is now read by OCR.
- **Checks at the floor price.** No gold value, but false alarms in the note: the offer checks at the floor price used the share counts at the cap, which differ when the offer is sized in rupees. They now use the counts at that price, the floor figure is the one most newspapers give (so one misread digit in one edition does not fail the check), and the parts are not held to the total where the advertisement shows the employee reservation on a row of its own.

The same pass filled note sections that the first runs left open, by reading what the documents say is not there. FIBE's cover states that the company is professionally managed and has no identifiable promoter: the promoter holding is then nil and there is no promoter group, with the statement quoted. Atomberg's prospectus states that it has no listed peers: the peer fields are shown as not applicable with that sentence as the reason, not as gaps. A P/E on a loss per share is not worked out, and says so. These go through one mechanism: a reader may record that a document states a value does not exist, and a field with no value from any source then shows that statement.

After the fixes the three cases score 200 of 201 (99.5%): FIBE 66 of 66, Lalbaba 69 of 70 and Atomberg 65 of 65, with none wrong, no disagreement left and none of the 12 price-dependent values wrong. All 191 values presented as reliable are right; 9 more are right and flagged low-confidence (FIBE's rating among them, which the page prints beside three other grades). The value still missing is the investor count on Lalbaba's scanned anchor table: the in-app OCR reads 8 of its 28 rows, and the engine states no count from a table it cannot add up. With cloud OCR turned on the whole table is read and the three cases score 201 of 201. Note sections populated went from 81.3%, 81.3% and 75.0% on the first run to 93.8%, 93.8% and 87.5%; Atomberg's credit rating section stays open because no document gives a rating. Each fault has a test on a made-up page (`tests/roundF.test.ts`, 28 tests): 26 fail on the engine as frozen before the round, and the other two are guards that pass on both. With all the fixes in, Tonbo is still at 102/102 and the nine earlier cases at 654 of 657, so across the twelve IPOs not used to build the engine the score is 854 of 858 (99.5%), none wrong. Round F's three IPOs are now development data like the others, and its first run (82.6%) is the estimate for the next new IPO. Its gold values were written by one reader on the day of the run and have not been checked by a second.

Round G, on 17 and 18 December 2026, was a rehearsal of the live test as well as a round: three IPOs nobody had worked on, run from the exchange's own archive files in one step (`npm run new-case`, the same flow as the New case screen; [rehearsal](rehearsal.md)). The engine was frozen first (`3016326`). The IPOs were the three that had closed most recently on NSE: Veritas Finance (a lender, Mainboard), Aditya Creative Ornaments (SME) and Mehta Hitech Industries (Mainboard). Their 215 gold values, with 3 more that depend on the final price, were written from the pages before any run, by one reader per IPO, and have not yet been checked by a second; they are kept outside the repository until a person checks them, and the reports say so. The one-step command typed every one of the 31 files right from its name or first page, set the SME board from Aditya's cover, and took 162 to 440 seconds an IPO, almost all of it OCR.

The first run found 168 of 215 values (78.1%): Veritas 62 of 65, Aditya 43 of 75 and Mehta 63 of 75, with none wrong (all 158 values presented as reliable were right), no disagreement and 47 gaps, every one reported as such. Aditya lost most: its restated statements date their columns "30-09-26", a year in two figures the reader did not know, so its balance sheet and cash flow were not read for any period. The other misses were new wordings and layouts: "Net Profit before tax", a "CIN:" and a programme box on the cover, "allocation of an aggregate of", an anchor table without % signs or paise and with two rows split over two lines, two new ways of saying no mutual fund was allocated shares, a scanned advertisement whose rupee sign OCR read as "2" and whose total lost its separators, the P/E stated before "at the floor price", "As of" dates, an industry P/E table that prints each company beside its figure, and a KPI label printed half above and half below its figures. One fix uncovered an older fault: a table of accounting ratios in A J Packaging (round E) became readable, and its columns came out shifted by one because its figures sit flush left under wider headings; headings are now placed over the figures they span. A financial year printed as "FY 2023-24" was also read as the year it starts, not the year it ends; it is now FY2024. Every fix has a test on a made-up page that fails on the code before it.

After the fixes the three cases score 212 of 215 (98.6%): Aditya 75 of 75, Mehta 75 of 75 and Veritas 62 of 65, none wrong. The three left were Veritas's number of anchor investors and its mutual fund shares and share, on a scanned anchor table that OCR breaks apart; the engine states nothing from a table that does not add up. They are read since the Round 3 OCR work merged on 18 December (two OCR readings of a scanned table fused and checked by arithmetic), which was done apart from this round: with it the three score 215 of 215, none wrong, Tonbo is at 102/102 and the twelve earlier IPOs at 857 of 858, none wrong. Across the six rounds, the first runs on the fifteen IPOs found 680 of 1,073 values (63.4%), 17 wrong while presented as reliable, and round G's first run (78.1%, none wrong) and round F's (82.6%, one wrong) are the best estimate for the next new IPO.

Reports: [round A first run](holdout/round-a-first-run.md), [round A after fixes](holdout/round-a-after-fixes.md), [round B first run](holdout/round-b-first-run.md), [round B after fixes](holdout/round-b-after-fixes.md), [round C tables, first reading](holdout/round-c-tables-first-run.md), [round C tables, after fixes](holdout/round-c-tables-after-fixes.md), [round D first run](holdout/round-d-first-run.md), [round D after fixes](holdout/round-d-after-fixes.md), [round E first run](holdout/round-e-first-run.md), [round E after fixes](holdout/round-e-after-fixes.md), round F first run with [the engine before the research-based changes](holdout/round-f-first-run-old-engine.md), [the frozen engine](holdout/round-f-first-run.md) and [the frozen engine with cloud OCR](holdout/round-f-first-run-cloud-ocr.md), [round F after fixes](holdout/round-f-after-fixes.md), [round F after fixes with cloud OCR](holdout/round-f-after-fixes-cloud-ocr.md), [round G first run](holdout/round-g-first-run.md), [round G after fixes](holdout/round-g-after-fixes.md).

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

On round E's first run, what the engine itself read was lower again, because of two faults (section 8) that raw OCR does not have. Matangi's English advertisement was never sent to OCR (its text layer holds only a header and a rule drawn with letters), and the two Hindi editions were read with Hindi and English data, which loses figures after the rupee sign. The engine's page text held 357 of the 762 figures (46.9%): 0 of 70 on Matangi's English advertisement (66 by raw OCR in mode 4), 23 of 70 on its Hindi one (65 with English data) and 28 of 151 on Jansatta (83 with English data). On the other seven pages it matched raw OCR exactly.

Both faults are fixed now. A text layer that is mostly one repeated character goes to OCR, and Hindi editions are read with English data, as they print the advertisement in English (text in Devanagari is then not read; no reader used it). The engine's page text now holds 520 of the 762 figures (68.2%), the same as raw OCR in mode 4 on every page. On Tonbo's Jansatta edition, English data reads the average peer P/E as 81.62 where Hindi data read 8.62, and the edition gives 10 more readings that agree with the other sources.

The page segmentation mode was not changed on these pages, but the choice of English data for Hindi editions was made on two of them (Matangi's Hindi advertisement and A J Packaging's Jansatta page). So these ten pages now shaped the engine too, and the next new scanned pages are the test of both.

**On new scanned pages again (round F).** Those next pages came with round F. Every figure on ten scanned pages of its three IPOs was listed from the page images on the day of the round: Lalbaba Engineering's price band advertisement in Financial Express, Jansatta and Dainik Statesman (107 figures on each), two pages of its anchor allocation letter (42 and 57), Atomberg's advertisement in Financial Express, Jansatta and Navshakti (53 on each) and FIBE's in Jansatta and Loksatta (86 on each). That is 751 figures. Here the score is of the engine's own page text, which is what the readers work on:

| Pages | Figures | Engine before the research-based changes | Engine frozen for the round | Frozen, with cloud OCR | After the round's fixes, in-app OCR | After the fixes, cloud OCR |
|---|---|---|---|---|---|---|
| The eight advertisement pages | 652 | 537 (82.4%) | 565 (86.7%) | 630 (96.6%) | 565 (86.7%) | 630 (96.6%) |
| Lalbaba's anchor letter (2 pages) | 99 | 60, from the scanner's text | 60 | 60 | 58 | 99 |
| All ten | 751 | 597 (79.5%) | 625 (83.2%) | 690 (91.9%) | 623 (83.0%) | 729 (97.1%) |

On pages that shaped nothing, the in-app OCR read 82.4% of the figures before the research-based changes and 86.7% with the second reading of rupee amounts (section 12), against 68.2% on round E's pages; these advertisements are sharper scans. Cloud OCR read 96.6%.

The anchor letter is a different case. It is a scan to which the scanner added its own invisible text, so on the first run no engine sent it to OCR, and the scanner's text held 60 of its 99 figures with the words out of order. Such a page now goes to OCR (section 8). The in-app OCR reads about as many figures from it (58: more on the first page, fewer on the table page), but as lines in reading order with a confidence, and the readers now find the letter's date, price, shares and amount. It still reads only 8 of the 28 rows of the allocation table, so the investor count stays missing. Cloud OCR reads all 99 figures, and with it the three cases score 201 of 201 ([report](holdout/round-f-after-fixes-cloud-ocr.md)).

**Every scanned page read twice (15 December).** A page read by the OCR in the application is now read a second time in sparse-text mode (Tesseract mode 11), which breaks sentences up but reads figures differently. The text the readers work on is still the first reading (mode 4, with the second reading of rupee amounts). The two readings are compared by the position of each word on the page (`src/engine/ocr/agree.ts`). For each figure the first reading gives, the comparison finds one of three things:

- the second reading gives the same figure, perhaps with other group separators ("3,60,000" and "360,000") or with its rupee sign read as a symbol, digit or letters ("₹348" and "3348");
- it reads nothing there, or only part of the figure;
- it gives another figure ("6,071.48" and "6,081.48", "3.17" and "317").

How often is the first reading right in each class? This was scored on the hand-listed figures of section 11: six tuning pages, round E's ten pages and round F's ten pages, 1,754 figures on 26 pages. The score counts the figures with separators, decimals or a % sign. These are the amounts, share counts and ratios the readers use: 1,336 figures of the in-app reading, 1,182 of them right (88.5%). `scripts/ocr-bench.ts --agree` scores it the way the loader does.

| What the second reading gives at the figure's place | Figures | First reading right |
|---|---|---|
| The same figure | 1,240 | 1,126 (90.8%) |
| Nothing, or part of the figure | 35 | 30 (85.7%) |
| Another figure | 61 | 26 (42.6%); the second reading is right in 21, neither in 14 |

So the rule is this. Where the second reading gives another figure, the first is wrong more often than right. Any value read from such a figure carries a doubt naming both readings ("The two OCR readings of page 2 differ on this figure: ..."), and a value read only from such a figure goes to a person. The doubt counts only the disputed figure inside the reading's place on the page. It is not raised when the two readings give the same figure elsewhere on the page, or when the value is worked out in the document from other figures.

Agreement raises no confidence. 114 of the 154 wrong figures were read the same way by both modes, mostly a rupee sign read as a digit in both. A figure the second reading did not read, or read only in part, is not doubted (30 of 35 right).

The rule finds 35 of the 154 wrong figures, at the price of 26 right figures doubted.

A first version doubted every figure the second reading gave in any other form. On the 13 cases it put doubts on 27 readings, 23 of them right ("₹259" against "3259").

- *On the cases.* All 13 cases were parsed again: 52 documents, 187 pages read by the in-app OCR, 179 of them with figures and compared. 4 readings were doubted. Two were misreadings: the market capitalisation in one of Mahanadi Coalfields' advertisements (the value in use comes from the other sources), and Tonbo's offer size in its Hindi edition (₹8,084.83 million for 8,094.83, already set aside as a misread by the cross-check of the editions). In the other two the first reading was right and the second wrong. No value in use was doubted, and the scores did not move: Tonbo 102 of 102, the twelve held-out IPOs 853 of 858, none wrong while presented as reliable.
- *The anchor tables.* An anchor letter's rows must agree through the allocation price and add up to the total. When the first reading's rows do not, the table is now tried again with the second reading's figure in each disputed place. It is taken only if every row then agrees and the rows add up. A made-up letter shows it working (`tests/anchorChecked.test.ts`). On the three letters whose investor count is still missing it adds nothing. On one, an investor's row and the total line are garbled in both readings. On the other two, neither reading gives enough rows. Cloud OCR reads all three (section 12).
- *Time.* The second reading takes about as long as the first: 216 seconds against 252 for the 26 pages, so OCR time per scanned page with figures nearly doubles. The command line, and so every score in this document, reads twice. The browser does so only when *Read scanned pages twice* is ticked on the New case screen. It is off by default, since the reference case's 27 scanned pages would take several minutes longer.

**Sharper renders of low-resolution advertisements (15 December).** Six advertisements were scanned at a low resolution: A J Packaging's three, Atomberg's Jansatta page, and FIBE's Jansatta and Loksatta pages. On them, the in-app reading read 435 of 678 hand-listed figures (64.2%) at 2,600 pixels wide. At 3,600 pixels it read 436, and at 5,200 pixels 444 (65.5%), in about 3.4 times the OCR time. The gain was not even: Atomberg's Jansatta page fell from 41 to 27 figures at 5,200. The sparse reading read fewer at both sizes (495 at 2,600, 486 and 485). So the render width was not changed. Binarisation had already read fewer figures (section 12).

**The anchor table copied by the model (WP8 step 3, 15 December).** When *Fill gaps with AI* leaves the number of anchor investors unread and the anchor letter is a scanned public document, each scanned page of the letter is sent as an image (one request a page, at most six pages). The model is asked only to copy the allocation table, row by row, as printed: serial number, name, shares, percentage and amount. It does no sum.

The code then takes the table only if:
- every row agrees by arithmetic: shares x the allocation price = the amount, or shares / the shares allocated = the percentage;
- the rows add up exactly to the shares allocated, a value the engine read from the letter, and the copied total line gives the same;
- where every row has a serial number, the numbers run 1, 2, 3 with no gap.

The count is then the number of rows, counted by the code, and it waits for a person like any reading of *Fill gaps with AI*. A table printed twice is taken once. Two different tables that both add up are left to a person.

It is tested with a stand-in model on a made-up letter (`tests/anchorTable.test.ts`, 12 tests). A row missing, repeated or misread, a serial number skipped, a total line that differs, a page that fails, the cost limit and a non-public letter all leave the count unsuggested.

How well a live model copies these three letters is not measured yet: there is no key on this machine. The plan of that run (`npm run holdout -- --case crystal --case lalbaba --case watrana --ai --live --dry-run --ai-task gaps`) sends 3, 5 and 2 page images, inside an estimate of about US$10.51 for the three cases if every value were asked twice. Until it is run, those counts are read only with cloud OCR. Advertisement tables are not copied this way: no value of an advertisement is missing on the thirteen cases.

## 12. Methods taken from published research

On 13 December 2026 the question was whether published work on OCR, document structure and page retrieval could raise the accuracy of the whole pipeline. The method had three steps. Each idea was first measured on the ten cases already in the repository. The ideas that helped were frozen in one commit (`fb68133`) before any new IPO was opened. Then the engine as it stood before (`767f3de`) and the frozen engine both read round F's three IPOs once (section 8).

| Idea, and where it comes from | What VeriIPO does now | On the ten earlier cases | On round F's new data |
|---|---|---|---|
| A server OCR engine reads noisy scans better than Tesseract (Hegghammer 2022, a benchmark of Tesseract, Amazon Textract and Google Document AI) | Optional cloud OCR. The scanned pages of documents classed PUBLIC can be read by Azure AI Document Intelligence (Read), through a small function on the app's own site (`api/`). It is off by default, and the in-app OCR stays as the fallback. | 976 of 1,003 hand-listed figures on 16 scanned pages (97.3%), against 742 (74.0%) | 690 of 751 figures on ten new scanned pages (91.9%), against 597 (79.5%) |
| Two recognisers combined by position, the second deciding where the first is unsure (ROVER, Fiscus 1997; Lund, Kennard and Ringger 2013; Reul et al. 2018) | A second reading of rupee amounts. The English OCR model has no rupee sign and prints a digit for it ("₹5,000.00" as "75,000.00"). Lines with such amounts are read again by the Hindi model, which has the sign, and the first character is replaced only where the English model was itself unsure of it. | 768 of the 1,003 figures (76.6%), up from 742, none lost | 625 of the 751 figures (83.2%), up from 597 |
| The structure of a long financial document from the headings printed on its pages (the FinTOC shared tasks, 2019 to 2022) | Chapters are also found from the headings on the pages. That route is taken when the contents list or its page numbers cannot be followed. | With the contents list switched off, the nine held-out IPOs still read 654 of 657 values; with no chapters at all they read 282 | No change: the old and the frozen engine read the same values from all three prospectuses |
| Several searches merged by reciprocal rank fusion (Cormack, Clarke and Büttcher 2009) | The pages sent to the language model for a missing value come from three searches (the field with its period, the field without it, and the field's statement or group), merged by rank. | The page that states the value is among the six sent for 701 of 727 hand-checked values (96.4%), against 646 (88.9%) with the single search | 189 of 198 values (95.5%), against 175 (88.4%) |

**Tried and left out.** Each was measured on the same hand-listed figures (241 on the six tuning pages, 762 on round E's ten pages).

- Binarisation before OCR (Sauvola and adaptive thresholds): 192 and 494 figures, against 222 and 520 without it.
- Larger page renders (the idea behind super-resolution for OCR, Lat and Jawahar 2018), at 3,600 and 4,800 pixels wide: fewer figures read than at 2,600. On the six low-resolution advertisements alone (15 December, section 11), 5,200 pixels read 444 of 678 figures against 435, for 3.4 times the OCR time, and fewer on one page.
- The English and Hindi models together in one pass: 518 of 762, no gain. The Hindi model alone: 152 of 762.
- Voting over several page segmentation modes for the whole page: about one point more, for two to three times the OCR time.
- Sparse-text mode for whole pages. It read the most figures (840 of 1,003 with the rupee rule), but it breaks sentences into pieces, and the nine held-out IPOs fell from 654 to 645 of 657 values, with one amount wrong and three new disagreements. More figures read on a page is not more values right in the note, so the mode is used only for the second reading of rupee amounts.
- A language model that corrects OCR text was not built. A model that rewrites a figure breaks the first rule of the project: every value must be the text of its page.

**What the changes did to the value score.** Nothing on a first run. On round F's three IPOs the old engine, the frozen engine and the frozen engine with cloud OCR found the same 166 of 201 values. The misses of a first run are layouts and wordings the readers have not met (section 8), and none of the four changes is about those. What the changes do raise is the share of figures read on a scanned page (section 11) and how often the right page reaches the language model. They pay off where a value hangs on a scan: read with cloud OCR, the nine earlier IPOs score 656 of 657 instead of 654 (the three values the in-app run misses are all investor counts on scanned anchor tables), and round F's three score 201 of 201 after their fixes instead of 200.

**Two more ideas from the same reading are used inside round F's fixes.** Voting across independent readings: where the same advertisement is read in several newspapers, the floor-price figure is the one most editions give. And correction by arithmetic constraints: the rows of the selling shareholder table must add up to the offer for sale stated on the cover, and the offer checks at the floor price are worked with the share counts at that price.

**Checks added from the team's accuracy playbook.**

- *Verified precision.* `npm run holdout` now also prints how many of the values presented as reliable match the hand-checked value. A wrong value that looks reliable is the costly error, so this figure should be 100%, whatever the coverage. It is 102 of 102 on Tonbo and 642 of 642 on the nine earlier IPOs. On round F it was 158 of 159 on the first run (FIBE's rating) and is 191 of 191 after the fixes.
- *Leak test.* `tests/leak.test.ts` reads all 13 answer keys and fails if any engine file holds the name of an issuer, lead manager, registrar or market maker of a case, a case's short name, a company identity number, or a figure of five or more significant digits from an answer key, in any unit. The first run of this test found no rule that named a case. It did find 28 real figures and names used as examples, in code comments and, in one place, in the prompt sent to the language model; all were replaced by made-up ones of the same shape.
- *One test per class of error.* Each fault of round F has a test on a made-up page (`tests/roundF.test.ts`, 28 tests). 26 of them fail on the engine as it was frozen before the round; the other two are guards that pass on both.

**14 December: two methods on document structure, tested on first runs.** The engines frozen before rounds D, E and F each read their round's three IPOs again, with and without each method, scored with today's answer keys (`docs/holdout/research-frozen-engines-2026-12-14.md`).

| Method, and where it comes from | What VeriIPO does now | Nine first runs (643 values) |
|---|---|---|
| Printed page numbers found as a sequence, whatever their printed form (Déjean and Meunier, "Versatile page numbering analysis", SPIE 6815, 2008) | Among the whole numbers in the first and last three lines of each page, runs of at least five pages whose number minus the page's position stays the same give the printed page, on pages the page-number reader left without one | 419 to 451; Matangi 19 to 51 of 75, because its contents list can now be followed. One value more is wrong while presented as reliable: an old reader's defect, fixed after round E, that the method let the engine reach |
| Chapter headings matched to a standard vocabulary after normalisation (arXiv 2105.11879, 1708.08721, 2604.05966; the vocabulary is the chapter list of SEBI's ICDR Regulations 2018) | A heading worded a little differently from a standard chapter title ("Summary of Offer Document") is taken for that chapter, both by the readers and when chapters are found from page headings | No change. A first test showed 29 more values on Watrana, but all of them came from reading "Table of Content" as "Table of Contents", which today's engine already does |

On today's engine neither method changes a value: 853 of 858 on the twelve held-out IPOs and 102 of 102 on Tonbo. Both failures were known before the methods were chosen, so the gain is an upper estimate; the next round of new IPOs will be run with and without them.

Sources: Hegghammer, "OCR with Tesseract, Amazon Textract, and Google Document AI: a benchmarking experiment", Journal of Computational Social Science 5 (2022), [link](https://link.springer.com/10.1007/s42001-021-00149-1). Fiscus, "A post-processing system to yield reduced word error rates: Recognizer Output Voting Error Reduction (ROVER)", 1997, [link](https://www.nist.gov/node/643126). Lund, Kennard and Ringger, "Combining Multiple Thresholding Binarization Values to Improve OCR Output", 2013, [link](https://dblp.org/rec/conf/drr/LundKR13). Reul et al., "Improving OCR Accuracy on Early Printed Books by combining Pretraining, Voting, and Active Learning", 2018, [link](https://arxiv.org/pdf/1802.10038). Lat and Jawahar, "Enhancing OCR Accuracy with Super Resolution", ICPR 2018, [link](https://cdn.iiit.ac.in/cdn/cvit.iiit.ac.in/images/ConferencePapers/2018/ocr_Ankit_Lat_ICPR_2018.pdf). On image preprocessing before OCR, including Sauvola's binarisation: [arXiv 2105.07983](https://arxiv.org/pdf/2105.07983). Déjean and Meunier, "Versatile page numbering analysis", Document Recognition and Retrieval XV, SPIE 6815 (2008). On matching labels to a standard vocabulary: [arXiv 2105.11879](https://arxiv.org/abs/2105.11879), [arXiv 1708.08721](https://arxiv.org/abs/1708.08721), [arXiv 2604.05966](https://arxiv.org/abs/2604.05966). The FinTOC shared tasks on the structure of financial documents: [2019](https://aclanthology.org/W19-6407/), [2020](https://aclanthology.org/2020.fnp-1.2/), [2021](https://aclanthology.org/2021.fnp-1.21), [2022](https://aclanthology.org/2022.fnp-1.12). Cormack, Clarke and Büttcher, "Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods", SIGIR 2009, [link](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf). Azure AI Document Intelligence, Read model, [documentation](https://learn.microsoft.com/azure/ai-services/document-intelligence/concept-read).

## 13. Round 3: Dual-View Consensus OCR, ROVER Row Fusion & Self-Consistent Verification (17–18 December 2026)

### 13.1 OCR Preprocessing Ablation (26 hand-listed pages, 1,754 figures)

Starting from the `round-d` (6p, 241 figures), `round-e` (10p, 762 figures), and held-out `round-f` (10p, 751 figures) corpus, intensity filters (gamma, soft Sauvola, contrast normalization + unsharp mask, `tessdata_best` float32 LSTM) and higher render widths (`3600px`) were screened on four low-DPI/ruled `round-e` broadsheets (raw `307/505 = 60.8%`): every intensity filter degraded OCR (`240–259/505`, generating 630–792 fake diacritics or erasing decimal dots), and `tessdata_best` scored `301/505` (`round-d 220/241`).

Removing only long, thin straight horizontal and vertical table rules (`src/engine/ocr/preprocess.ts`, pure TypeScript, zero native dependencies, `minHorizontal=55`, `minVertical=55`, `darkThreshold=175`, `maxThickness=4`) paired with sparse-text mode (`PSM 11`) improved figure recall super-additively (`H` alone `+16`, `V` alone `+12`, `H+V` `+41`, `H+V+PSM11` **`+76`** → `383/505 = 75.8%`). On the full 26-page benchmark:

| Pipeline | `round-d` (6p, tuning) | `round-e` (10p, tuning) | `round-f` (10p, **held-out**) | Total (26p, 1,754) |
|---|---|---|---|---|
| Baseline in-app (`raw PSM 4`) | 222/241 (92.1%) | 546/762 (71.7%) | 624/751 (83.1%) | 1,392/1,754 (79.4%) |
| Baseline (`raw PSM 11`) | 225/241 (93.4%) | 591/762 (77.6%) | 603/751 (80.3%) | 1,419/1,754 (80.9%) |
| `noline2 + PSM 4` (rejected) | 210/241 (87.1%) | 590/762 (77.4%) | 582/751 (77.5%) | 1,382/1,754 (78.8%) |
| `noline2 + PSM 3` (rejected) | 206/241 (85.5%) | 617/762 (81.0%) | 587/751 (78.2%) | 1,410/1,754 (80.4%) |
| `noline5 + PSM 11` (side-verified, `thr=195`) | **234/241 (97.1%)** | 627/762 (82.3%) | 658/751 (87.6%) | 1,519/1,754 (86.6%) |
| **`noline2 + PSM 11` (Pass 2 `ocrAlt`)** | 228/241 (94.6%) | **636/762 (83.5%)** | **669/751 (89.1%)** | **1,533/1,754 (87.4%, +8.0 pp)** |

`Lalbaba` Anchor (p1+p3) jumped from `59/99` to `94/99 (94.9%)`, and dropped figures fell to `2/1,754 (0.11%)`. Note that `raw PSM 4` stays Pass 1 so prose sentences remain intact; `thin-rules + PSM 11` runs as Pass 2 (replacing the previous Pass 2 with **zero extra OCR calls**), storing `ocrAlt` only on `ANCHOR_ALLOCATION` and `PRICE_BAND_AD` documents and leaving original color pages untouched for Azure DI and Claude.

### 13.2 Multi-View Fusion, Bootstrap Skew, Block Rescue & Algebraic Verification

- **ROVER multi-view row fusion (`readCheckedAllocationsFused`, `anchorChecked.ts`).** Combines arithmetic-verified anchor rows from Pass 1 (`raw PSM 4`) and Pass 2 (`thin-rules PSM 11`) by page and vertical position, accepting a table only when non-overlapping rows sum exactly to `openShares`. Solved `APPL Containers` (`68/68 = 100.0%`).
- **Bootstrap residual skew estimation (`anchorChecked.ts`).** When `0.7×H` yields `< 3` matched pairs due to slight scan skew across wide columns (e.g. `1.5°` = `~6pt` across `235pt`), bootstraps slope from `1.6×H` strictly gated by exact `shares × price = amount` arithmetic before re-running at `0.7×H`. Solved `Mahanadi Coalfields` (`76/76 = 100.0%`) with zero extra OCR.
- **Conditional 3rd-pass table-block rescue (`thin-rules + PSM 6`).** Runs only on scanned `ANCHOR_ALLOCATION` letters whose table still fails to sum after Pass 1, Pass 2, `withSecondFigures`, and ROVER fusion (`ocrBlock` cached as `null` when attempted and failed to prevent re-OCR loops). Solved `Veritas Finance` (`61/61 = 100.0%`, `18/18` rows exact).
- **Price-verified rupee-digit repair & `anchorPriceInBand()`.** Strips a leading rupee-lookalike digit from `anchor.price` only when an allocation table verifies strictly more rows via `shares × candPrice = amount` (rejects shift-invariant share-premium differences alone). Any remaining out-of-band anchor price and derived amount are flagged `low-confidence`. Solved blind `Svatantra Microfin` (`59/71, 2 wrong` → `71/71 = 100.0%`, `38/38` rows exact).
- **Price-band ad market-cap sanity lock (`priceBandAd.ts`).** Rejects garbled rows whose floor/cap market-cap ratio exceeds `2.5×` (SEBI ICDR caps `cap/floor ≤ 1.20`) while keeping valid un-repaired amounts whose adjacent share column was OCR-truncated.

### 13.3 End-to-End Verification (`1,497/1,503 = 99.6%` across 21 IPOs, `0` wrong)

On the current code (`npm run typecheck`, `1,007/1,007` tests including `tests/leak.test.ts` and 15 tests in `tests/round3Ocr.test.ts`, `npm run build`), 100% local Tesseract.js OCR achieved:

- **Tonbo reference case:** `102/102 (100.0%)`, `24/24` calcs, `44/44` re-derived, `328/328 (100.0%)` traceability, `26/26` policy, `100.0%` note sections, `99.3%` mandatory, `35/35` cross-checks, `88.0%` estimated productivity gain.
- **All 12 repository dev IPOs:** `857/858 (99.9%)`, `0 wrong`, `0 missing` (vs `853/858` on `86538df`; all 4 previously missing scanned anchor counts — `lalbaba` `70/70`, `crystal` `79/79`, `mahacoal` `76/76`, `watrana` `72/72` — solved locally; `swara` `71/71`; only `matangi` `74/75` due to a real abridged-vs-RHP conflict).
- **7 prior unseen Dec 2026 IPOs (local OCR):** `467/472 (98.9%)`, `0 wrong`, `0 missing` in catalogue (vs `458/472 = 97.0%` local and `464/472 = 98.3%` Azure DI on `86538df`).
- **Blind holdout `Svatantra Microfin` (`71` values):** `71/71 (100.0%)`, `0 wrong` (vs initial blind `59/71`, `2 wrong reliable`).
- **Azure DI cached check (`applcontnr`, `veritasfin`):** `129/129 (100.0%)`, `0 wrong`, `0 missing`.

Remaining non-100% items across all 21 IPOs: `matangi` (1 real abridged-vs-RHP conflict), `sfabtech` (2 real internal RHP conflicts: p118 KPI table vs p72/p234 Restated P&L for `fin.pat`), `ujinpharma` (2 conflicts: internal RHP anchor date p549 vs Cover + BRLMs), and `sillverton` (1 gold key `kpi.debtToEquity` not present in `src/engine/catalog/fields.ts`).

## 14. Round 4: NBFC Schedule III Division III, Proceeds, Cross-Checks & OCR Union Analysis (18 December 2026)

### 14.1 Multi-Dump OCR Voting vs Oracle Union Ceiling (`26p`, `1,754` figures)

Five Tesseract dumps (`noline2_p11`, `noline5_p11`, `noline5b_p11`, `noline2_p3`, `noline2_p4`) were compared against the 1,754-figure benchmark:

- Singles: `noline2_p11` `1,522 (86.8%)`, `noline5_p11` `1,507 (85.9%)`, `noline5b_p11` `1,489 (84.9%)`, `noline2_p3` `1,383 (78.8%)`, `noline2_p4` `1,355 (77.3%)`.
- **Naive 2-of-3 majority vote (rejected):** `1,512/1,754 (86.2%)` — worse than single `noline2_p11` because `PSM 3` introduces correlated noise.
- **5-view Oracle Union ceiling:** **`1,602/1,754 (91.3%)`** (`691/751 = 92.0%` on held-out `round-f`). The remaining 235 errors in `noline2_p11` are `oneDigitSub` `110 (47%)`, `commaToDot` `48 (20%)`, `dropped` `47 (20%)`, `lostDot` `25 (11%)`, `rupeeLeadDigit` `5 (2%)`, half concentrated on 3 low-DPI broadsheets.

### 14.2 Completeness & Cross-Check Improvements

General fixes for Schedule III Division III (NBFC) liquidity-order balance sheets (`statements.ts`, `reconcile.ts`, `metrics.ts`), multi-tier/bottom-of-page proceeds tables (`proceeds.ts`), NBFC Tier I objects and promoter prose (`rhp.ts`), and net-of-employee-discount market cap / fully-diluted promoter checks (`crossChecks.ts`) preserved **`1,497/1,503 (99.6%)`** gold accuracy (`0` wrong reliable) while raising:

| Case | Metric | Before Round 4 | Round 4 |
|---|---|---|---|
| `svatantra` (NBFC-MFI) | Mandatory / Crit miss / Cross-checks | `69.3%` / `12` / `1 fail` | **`80.6%` / `2` / `23/23`** (`totalDebt` 4/5 validated, 1 conflict) |
| `veritasfin` (NBFC) | Mandatory / Crit miss / Cross-checks | `67.7%` / `10` / `0 fail` | **`79.0%` / `0` / `25/25`** (`totalDebt` 5/5 ok) |
| `sillverton` | Mandatory / Crit miss / Proceeds | `80.1%` / `2` / missing | **`80.4%` / `1` / extracted** (`xc 20/21`, real issuer ad typo kept) |
| `sfabtech` | Sections / Mandatory / Crit miss | `82.4%` / `72.5%` / `8` | **`88.2%` / `73.1%` / `6`** |
| `applcontnr` | Sections / Mandatory / Crit miss | `88.9%` / `90.9%` / `5` | **`94.4%` / `91.6%` / `3`** |
| `milegears` | Mandatory / Crit miss | `85.0%` / `3` | **`85.3%` / `2`** |
| `acol` | Mandatory / Crit miss | `77.1%` / `5` | **`77.4%` / `4`** |
| `swara` | Cross-check failures | `2 fail` | **`0 fail`** (exact net of employee discount) |

Verified on `npm run typecheck`, `43/43` Vitest files, `npm run build`, `node scripts/accuracy-gate.mjs --quick` (`Tonbo 102/102`, 12 dev `857/858`, `0 wrong`), and all 8 Dec 2026 IPOs (`538/543 = 99.1%`, `535/535 = 100.0%` verified precision, `0 wrong`).

## 15. Round 5: Adaptive ~300-DPI Dual-View OCR, Multi-Scale ROVER Fusion & Post-OCR Numeric Punctuation Repair (18 December 2026)

### 15.1 Research Hypotheses & Root-Cause Analysis

Error inspection of the 5 saved OCR dumps (`26` pages, `1,754` figures) revealed:
1. The **5-view oracle union ceiling is `1,665/1,754 (94.9%)`** (`round-d: 240/241 = 99.6%`, `round-e: 705/762 = 92.5%`, held-out `round-f: 720/751 = 95.9%`).
2. **140 of 218** remaining misses (`64.2%`) occurred on just **4 broadsheets** where median pure-digit pixel height at `2600px` was **`15–17px`** (`~200 DPI`) — half of Tesseract LSTM's documented `30–33px` (`~300 DPI`) optimum (Smith 2007).
3. In `parseNumber()`, impossible OCR comma/dot swaps silently returned `null` or shifted magnitude by `100×–1,000×`.

### 15.2 Ablation Table (26p, 1,754 figures — 100% local Tesseract.js)

| Method | `round-d` (6p) | `round-e` (10p) | `round-f` (10p, **held-out**) | Total (26p) |
|---|---|---|---|---|
| Baseline `raw PSM 4` | 222/241 (92.1%) | 546/762 (71.7%) | 624/751 (83.1%) | 1,392/1,754 (79.4%) |
| Round 3 `2600px noline2 + PSM 11` | 230/241 (95.4%) | 636/762 (83.5%) | 670/751 (89.2%) | 1,536/1,754 (87.6%) |
| `+ repairOcrNumericPunctuation` alone | 230/241 (95.4%) | 639/762 (83.9%) | 673/751 (89.6%) | 1,542/1,754 (87.9%) |
| Blind `3900px` scaled (over-upscaled `>=270 DPI` pages, **rejected**) | 223/241 (92.5%) | 629/762 (82.5%) | 664/751 (88.4%) | 1,516/1,754 (86.4%) |
| `fuse(base, adapt)` on all `h<24` + punct | 230/241 (95.4%) | 649/762 (85.2%) | 684/751 (91.1%) | 1,563/1,754 (89.1%) |
| **Gated `p50 <= 17px` `3900px` scaled + ROVER + punct (shipped)** | **230/241 (95.4%)** | **656/762 (86.1%)** | **684/751 (91.1%)** | **1,570/1,754 (89.5%)** |

*(6/6 pages with `p50 <= 17px` gained: `ajpack FE +2`, `ajpack Jansatta +11`, `ajpack Mana Telangana +7`, `Atomberg Jansatta +3`, `FIBE Jansatta +8`, `FIBE FE +3`; 0/20 normal-DPI pages touched. Punctuation repair audit: `12/12` edits valid, `0` false positives. Also tested and rejected: single-word `crop_psm8` `28%–39%`, blind `crop_psm7` overwrite `376/539` vs `388/539`, correlated 3-view `base+adapt+crop7` `1,538/1,754`, and `deskew+gapbridge` `389/539` vs `388/539`.)*

### 15.3 Implementation & Verification

- Pure TS modules: `src/engine/ocr/punct.ts` (`repairOcrNumericPunctuation`, `repairOcrPagePunctuation`, `medianDigitHeightPx`, `fuseScaledOcrReadings`), `thinRuleOptionsForWidth` in `src/engine/ocr/preprocess.ts`, wired identically in `src/app/platform.ts`, `src/cli/nodePlatform.ts`, and `src/engine/pdf/load.ts`.
- Additional completeness fixes (`src/engine/extract/rhp.ts`): narrowed promoter sub-heading guard (`milegears` `cap.promoterPrePct` conflict → `validated: 91.66%`) and NBFC single-object Tier I `objects.freshIssueUse` `not-applicable` (`svatantra` mandatory `80.6% → 80.9%`, critical missing `2 → 1`).
- Live `parsePdf` verified on `ajpack/Jansatta.pdf` (page 1 escalated `203 → 298 DPI`, page 2 `182 → 269 DPI`, zero warnings).
- `tests/round5OcrPunct.test.ts` added; full verification: `47/47` Vitest files, `npm run typecheck`, `npm run build`, `accuracy-gate --quick` (`Tonbo 102/102`, 12 dev `857/858`, `0 wrong`), 8 Dec 2026 IPOs (`538/543 = 99.1%`, `535/535 = 100.0%` verified precision, `0 wrong`).

Sources added: Nguyen, Jatowt, Coustaty & Doucet, "Survey of Post-OCR Processing Approaches", *ACM Computing Surveys* 54(6) (2021); Smith, "An Overview of the Tesseract OCR Engine", ICDAR (2007).

## 16. Round 6: ROVER Sparse-vs-Line Reconciliation, `dot < comma`, Decimal-Dot Restoration & `tessdata_best` Study (18 December 2026)

### 16.1 Error Inspection & Oracle Ceiling

Inspecting the 181 remaining Round 5 misses (`1,573/1,754 = 89.7%` exact on disk) showed:
- **7-view Tesseract oracle ceiling:** **`1,705/1,754 (97.2%)`** (`132/181` remaining misses already appear correctly in another local Tesseract view!).
- **77 recoverable disagreement tokens:** **`lenLonger = 34 (44%)`** (`PSM 11` fragmented comma-grouped numbers), **`dotPresent = 20 (26%)`** (`PSM 11` dropped faint 1–2px decimal dots while `PSM 4`/`PSM 3` kept them), `higherMinSym = 22`.

### 16.2 `tessdata_best` & MBR Ablations (26p, 1,754 figures)

| Method | `round-d` (6p) | `round-e` (10p) | `round-f` (10p, **held-out**) | Total (26p) |
|---|---|---|---|---|
| Baseline `raw PSM 4` | 222/241 (92.1%) | 546/762 (71.7%) | 624/751 (83.1%) | 1,392/1,754 (79.4%) |
| `tessdata_best` 2600px `thin-rules + PSM 11` (rejected) | 228/241 (94.6%) | 607/762 (79.7%) | 648/751 (86.3%) | 1,483/1,754 (84.5%) |
| `tessdata_best` adaptive `3900px` (rejected, `3×` slower) | 228/241 (94.6%) | 645/762 (84.6%) | 655/751 (87.2%) | 1,528/1,754 (87.1%) |
| Heterogeneous `fastAd + bestAd` (`+15 MB`, `3×` slower, rejected) | 233/241 (96.7%) | 659/762 (86.5%) | 687/751 (91.5%) | 1,579/1,754 (90.0%) |
| MBR 6-view + `minSymConf` + `validGrp` + `colPrior` | 236/241 (97.9%) | 656/762 (86.1%) | 678/751 (90.3%) | 1,570/1,754 (89.5%) |
| Round 5 `nl2 + adapt + punct` | 230/241 (95.4%) | 656/762 (86.1%) | 684/751 (91.1%) | 1,570/1,754 (89.5%) |
| Round 6 **no-adapt** (`nl2 + punct + p4` only, `0ms` extra OCR) | 235/241 (97.5%) | 654/762 (85.8%) | 678/751 (90.3%) | 1,567/1,754 (89.3%) |
| **Round 6 production (`nl2 + adapt + dot<comma + complete>frag + dot-restore`)** | **235/241 (97.5%)** | **667/762 (87.5%)** | **689/751 (91.7%)** | **1,591/1,754 (90.7%)** |

*(In the offline dump evaluation above, `p4` is the saved `noline2_p4` dump because `raw_p4` was not saved separately; in production `reconcileSparseWithLinePass` uses Pass 1 `raw PSM 4`, adding zero extra OCR calls. Extended `dot < comma` audit: `3/3` hits, `0` false edits (`30.11.2026,`, `22.914,`, `3.558,` untouched). Same-digits decimal-dot restoration audit: `7/7` wins, `0` losses. Complete-over-fragment initially had `21` wins / `3` rupee-prefix losses (`03180`, `2400`, `2120`), all eliminated by guarding `RUPEE_PREFIX_DIGITS_RE = /^(?:0?[237])$/`.)*

### 16.3 Verification

- `src/engine/ocr/punct.ts`, `src/engine/pdf/load.ts`, and `tests/round6OcrRover.test.ts` (zero extra dependencies, zero bundle bloat).
- `npm run typecheck` (0 errors), `48/48` Vitest files, `npm run build`, and `node scripts/accuracy-gate.mjs --quick` (`GATE PASSED`: Tonbo `102/102`, 12 dev `857/858`, `0 wrong`).
- Held-out `round-f` **`689/751 (91.7%)`** is within **`0.2 pp` (`1` figure)** of Azure AI Document Intelligence (`690/751 = 91.9%`), running 100% locally in the browser.

Sources added: Kumar & Byrne, "Minimum Bayes-Risk Decoding for Statistical Machine Translation", NAACL (2004); Hemmer et al., "Confidence-Aware Document OCR Error Detection" (ConfBERT), arXiv:2409.04117 (2024).
## 17. Figures on scanned pages: form, choice and a third reading (18 December 2026)

The question was whether published methods for combining and correcting OCR output could raise the number of figures the first reading of a scanned page gets right. The first reading is the text every reader uses on every scanned page; sections 15 and 16 improve the second reading, which is kept as a separate view on anchor letters and advertisements. Three methods were tried on the 26 hand-listed scanned pages of section 11 (1,754 figures). The two readings of each page were saved once, so that each rule could be scored in seconds, and the third readings were made from the page images. A rule was kept only if it turned no right figure into a wrong one on these pages. These pages are development data: all of them have been looked at before, and the settings below were chosen on all 26.

| Method, and where it comes from | What VeriIPO does now | Changes on the 26 pages |
|---|---|---|
| A figure written in a form no figure has is put right: the fewest swaps of its commas and points that give exactly one well-formed figure, or the second reading's figure when it has the same digits. The noisy-channel correction of a misspelt word (Kernighan, Church and Gale 1990), with the candidates limited by the grammar of written amounts, as a cheque reader verifies the syntax of the amount it reads (Oliveira, Sabourin, Bortolozzi and Suen 2002) | "2,04.15.618" is read as 2,04,15,618 and "18,46.000" as 18,46,000, where the number reader made 2.04 and 1,846.000 of them or nothing. The form says where the separators go, not that the digits are right, so a change of form stands only when a third reading of the place (below) gives the new figure exactly. Dates ("31,2025", "31.03.2025") and figures that may be cut short ("27,61") are left alone | 14 changes, all 14 now right |
| The two readings give other digits and only one is a well-formed figure: that one is used. Selection between the outputs of several recognisers by a feature of each output (Lund, Walker and Ringger 2011) | "W030" and "10.30": the second. Not where the second differs only by a rupee sign read as a 3 or 7 in front ("¥520" and "7520") | 7 changes, 3 now right; the other 4 were wrong in both readings and are not on the hand lists |
| Both readings are well-formed figures with other digits: two readers cannot outvote each other, so a third reads the place. Voting needs at least three recognisers (ROVER, Fiscus 1997); readings of the same image made differently make different errors (Lund, Kennard and Ringger 2013; Reul et al. 2018) | The first reading's box, with a margin of 4 pixels, is cut out, enlarged twice and read as one line. It decides only when it gives one of the two figures exactly; otherwise the first reading stays, as before | 80 ties, 20 changes, 18 now right; the other 2 are not on the hand lists |

**Figures the first reading gets right: 1,392 (79.4%) before, 1,426 (81.3%) after, and no right figure made wrong.** By round: round D's six tuning pages 222 to 228 of 241, round E's ten pages 546 to 562 of 762, round F's ten pages 624 to 636 of 751. This was measured with the second reading as it was before sections 15 and 16. Run as the application runs it today, with the second reading of sections 15 and 16 (the page loader itself, `npx tsx scripts/ocr-bench.ts --loader`), the first reading gets 1,391 (79.3%) without the rules and **1,431 (81.6%)** with them: round D 222 to 228, round E 546 to 567, round F 623 to 636. The third readings add about 0.2 seconds a page.

**Nothing is silent.** Every figure the rules change is recorded on the page with what was read and its place (`ocrReadings.changed`), and a value read from it carries a doubt that names the readings ("The two OCR readings of page 1 differ on this figure: "8,084.83" and "8,094.83"; a third reading of the place gives "8,094.83", so 8,094.83 is used. Check it on the page image"), so a person checks it before it is used, as before. The two readings are compared as each read the page: the view of section 16 that takes figures from the first reading is still the view the anchor and advertisement readers fall back on, but a reading compared with figures taken from the other cannot show where the two disagree.

**Tried and left out.**

- Choosing the reading with the higher OCR confidence where both are figures: it turned 34 right figures wrong, and on round F it read fewer figures than the reading before the round (622 against 624). Tesseract's word confidences do not tell the right reading from the wrong one here.
- A third reading where neither reading is a well-formed figure: it turned 29 right figures wrong and lowered the total.
- In the first trials of the third reading: at the size the page was rendered, with a wider margin of 8 pixels, or in single-word mode, it misread more or took in neighbouring text, and each made right figures wrong. Cutting out the boxes of both readings together took in a neighbouring "10" once, and matching the third reading by its digits alone, not the figure exactly, made "1600" into 15.00, which the other reading gave wrongly.
- Changing a figure's form on its form alone (1,434 figures), or when the second reading gave the same figure (1,432). On round G's advertisements both readings gave "1.78,76,000" for 1,79,76,000: the repair made a readable wrong figure of a misreading the readers used to skip, and a cross-check flagged three right values for a person. And since section 15 the second reading's own separators are put right by rule before the two are compared, so its form is no longer evidence. A change of form now needs the third reading.

**What it does to the values.** The value sets were already at the ceiling the readers allow, and they stay there on the merged engine: Tonbo 102 of 102, the twelve earlier IPOs 857 of 858, round G 215 of 215 (214 of 214 values presented as reliable right), none wrong while presented as reliable. A change of form that all three readings give alike carries a note, not a doubt, so the right values read from such figures are not set before a person. Tonbo's Jansatta edition shows what the rules cannot do: with the second reading as it was before section 15, its offer size at the floor price (8,084.83 read for the printed 8,094.83, ₹ million) was a tie, and the third reading put it right; with the second reading of section 15 both readings give 8,084.83, no rule can see a misreading both share, and the other editions outvote it as before (the reconciliation of section 6).

The rules also brought out a weakness in the anchor reader. On Mahanadi Coalfields' scanned letter the main table's TOTAL line had an amount the number reader could not parse, so the line was skipped. Once its form was put right it counted, and by then a wrapped investor row higher on the page, whose figures stand alone on their line and read like a total row without the word TOTAL, had been taken for the main table's total. The real total was then taken for the mutual fund table's, and two values went into conflict (74 of 76 on a first gate run). A line without the word TOTAL now ends the main table only when it gives the shares the letter's opening sentence allocates to anchor investors (`tests/tables.test.ts`).

Not measured yet: the effect on the first run of an IPO the engine has not seen. Scanned anchor letters and advertisements are where first runs lose values (sections 8 and 11), so more figures read right there should mean fewer gaps on the next new IPO, but that has to be shown on the next round.

Sources: Kernighan, Church and Gale, "A Spelling Correction Program Based on a Noisy Channel Model", COLING 1990, [link](https://aclanthology.org/C90-2036/). Oliveira, Sabourin, Bortolozzi and Suen, "Automatic recognition of handwritten numerical strings: a recognition and verification strategy", IEEE Transactions on Pattern Analysis and Machine Intelligence 24(11), 2002, [link](https://espace2.etsmtl.ca/id/eprint/2109/). Lund, Walker and Ringger, "Progressive Alignment and Discriminative Error Correction for Multiple OCR Engines", ICDAR 2011, [link](https://dblp.org/rec/conf/icdar/LundWR11). Reul, Springmann, Wick and Puppe, "Improving OCR Accuracy on Early Printed Books by utilizing Cross Fold Training and Voting", DAS 2018, [link](https://arxiv.org/abs/1711.09670). Fiscus 1997 and Lund, Kennard and Ringger 2013 as in section 12.

## 18. Print forms: one typography at load, and a robustness bench (20 December 2026)

The question was how much of what the engine reads depends on the print form of a document and not on what it says. A new prospectus prints the same fact another way: a date as "31-Mar-26", "crore" as "cr", the rupee sign as "INR", the hyphen of "Pre-Offer" as an en dash, a negative figure with a true minus sign. First runs on new IPOs lose values to such differences (section 8), and so far they were found only when the next IPO happened to print them.

The method is invariance testing: metamorphic testing (Chen, Cheung and Yiu 1998), in the form of the invariance tests of CheckList (Ribeiro, Wu, Guestrin and Singh 2020). An input is changed in a way that must not change the answer, and the two answers are compared, so no new answer key is needed. Here each of 39 rules rewrites the parsed pages of a case's offer documents (prospectus, abridged prospectus, price band advertisement, anchor letter, exchange notice) into another common print form without changing the meaning (`src/cli/perturb.ts`). The case is built again from the rewritten pages and scored against the same hand-checked values (`scripts/robustness-bench.ts`). Only values that are right as printed are counted. A value lost under a rule names a reader that depends on one print form, and `--explain` prints where it was read, with the lines before and after the rewrite.

### What was built in

Typography that carries no meaning is now written one way when pages are read (`plainTypography` and `retypeset` in `src/engine/pdf/layout.ts`, applied when cells are built and when a cached parse is read back in `src/cli/loadCase.ts`):

- a hyphen in its other code points (U+2010, U+2011), an en dash between two letters, the true minus sign (U+2212) and a dash printed against the figure it negates are written "-";
- soft hyphens and zero-width characters are dropped;
- ligatures (U+FB00 to U+FB06) are written as their letters.

A range ("2025–26"), a nil in a table and the dash of a sentence stay as printed (`tests/typography.test.ts`; the rewriting rules have their own tests on made-up strings in `tests/perturb.test.ts`).

### What it measured

Thirteen cases (Tonbo and the twelve earlier IPOs): 959 of their 960 hand-checked values are right as printed. The four rewrites the typography rule answers were run on the same commit with the rule switched off and with it on:

| Rewrite | Lost without the rule | Of those, wrong while presented as reliable | Lost with the rule |
|---|---|---|---|
| The hyphen inside a word written as an en dash | 31 of 959 | 0 | 0 |
| The same hyphen written as a non-breaking hyphen | 33 of 959 | 0 | 0 |
| A negative figure in brackets written with a true minus sign | 4 of 959 | 4 | 0 |
| The same figure written with an en dash before it | 4 of 959 | 4 | 0 |
| **The four** | **72 of 3,836** | **8** | **0 of 3,836** |

The eight wrong values are one finding met twice. A loss per share printed with a minus sign that is not the hyphen was read without its sign, in basic and diluted earnings per share and their weighted averages, and presented as reliable. With the rule the two hyphen rewrites leave no cell changed, because the rule writes them back as the page is read, and the two minus rewrites still change 8,069 cells and lose nothing.

All 39 rewrites on today's engine (`91e4a1d`):

| Cases | Values right as printed | Value checks kept over the 39 rewrites | Lost | Of those, wrong while presented as reliable |
|---|---|---|---|---|
| Tonbo and the twelve earlier IPOs | 959 of 960 | 37,173 of 37,401 (99.39%) | 228 | 9 |
| Round G's three IPOs (answer keys by one reader each, not checked by a second, kept outside the repository) | 215 of 215 | 8,346 of 8,385 (99.53%) | 39 | 3 |

Nineteen of the 39 rewrites lose nothing on the thirteen cases: dates as "March 31, 2026", financial years as "Fiscal 2026", "FY 2026", "FY 2025-26" and "Financial Year 2025-26", negative figures with a hyphen, a true minus sign or an en dash, row labels in capitals, in title case and in sentence case, every dash as a hyphen, the hyphen of a word as an en dash, a non-breaking hyphen or a space, a space before a colon, straight and curly quotation marks, and "Ltd." for "Limited". The other twenty:

| Print form | Lost on the thirteen cases (wrong while presented as reliable) | Lost on round G (wrong while presented as reliable) |
|---|---|---|
| Dates as "31-Mar-26" | 92 (4) | 14 (2) |
| "million" as "mn" and "crore" as "cr" | 36 | 8 |
| The rupee sign read as a backtick (a font that prints the sign on that key) | 16 (1) | 3 |
| Dates as "31 March 2026" | 13 | 2 |
| Dates as "31st March, 2026" | 13 | 2 |
| The rupee sign as "INR" | 12 (1) | 3 |
| "lakh" as "lac" | 9 | 4 |
| "Rs." as the rupee sign | 6 | 0 |
| Dates as "31.03.2026" | 5 | 1 |
| Dates as "31/03/2026" | 5 | 1 |
| Financial years as "FY26" | 4 | 0 |
| "and" in a heading as "&" | 4 | 1 (1) |
| A slash between words with spaces ("Bid / Offer", "P / E") | 3 | 0 |
| A space before the per cent sign | 3 (2) | 0 |
| The rupee sign as "Rs." | 2 | 0 |
| Five more, one value each: "Offer" and "Issue" exchanged, scale words in the other number, grouping in thousands, Indian grouping, "&" as "and" (1) | 5 (1) | 0 |
| **All** | **228 (9)** | **39 (3)** |

Most lost values come out missing or as two readings put to a person, which the app reports as exceptions. Twelve of the 267 come out wrong while presented as reliable, which is the kind that must not happen, and they are the first to fix. The one value of the thirteen cases that is not right as printed is read right under two of the rewrites, which suggests that its reader depends on the print form too.

### What it does not show

- These are stress forms, not a first run. A rewrite changes every matching cell of every offer document at once, which no prospectus does, so the share kept is not an accuracy on new IPOs. The use of the bench is the list of readers that depend on one print form.
- The list is open. Only the typography rule is built in; the readers behind the other 267 losses are as they were. The planned fix is general: one shared pattern each for dates, financial years, scale words and the rupee sign, used by every reader, each with a test, and measured again with the bench.
- A loss can be the fault of the rewrite and not of a reader: a rule can write a form that no document prints, or change a cell it should leave alone (bracketed footnote marks were first taken for negative figures, and the rule was corrected). Each loss is read with `--explain` before it is called a weakness.
- Scanned pages are rewritten in their OCR text, not as images, and only the offer documents are rewritten.
- The comparison without the typography rule was made on the thirteen cases only, not on round G.

To run it: `npx tsx scripts/robustness-bench.ts` for the thirteen cases, with `--case a,b`, `--only <rules>`, `--explain`, `--out <file>`, and `--manifests <dir> --gold <dir>` for cases kept outside the repository. The thirteen cases took about five minutes split over five processes on the development laptop (a rough timing). The full tables, with every lost value by case and field, are in `docs/holdout/robustness-bench-2026-12-20.md`.

Sources: Chen, Cheung and Yiu, "Metamorphic Testing: A New Approach for Generating Next Test Cases", Technical Report HKUST-CS98-01, Hong Kong University of Science and Technology, 1998, [link](https://arxiv.org/abs/2002.12543). Ribeiro, Wu, Guestrin and Singh, "Beyond Accuracy: Behavioral Testing of NLP Models with CheckList", ACL 2020, [link](https://aclanthology.org/2020.acl-main.442/).

## What is not measured here

- More IPOs. Thirteen cases (ten Mainboard, three SME) are a small sample, and on their first runs the twelve not used to build the engine found between 23.6% and 97.2% of their hand-checked values (56.6%, 57.8% and 82.6% for rounds D, E and F, each run after all the earlier fixes; section 8). A new issuer's layout can still break a pattern, as Matangi Rubber's page numbers did. Such a field mostly shows up as missing, with an exception; on the first runs, 17 of 858 values were wrong.
- A second reader for the gold values. Each value was written from its page by one reader, with the file, the page and the evidence text beside it. No second person has checked them, and round F's were written on the day of its run.
- OCR on other scans. The OCR readings here are checked against the page images, and readings below 0.9 confidence that disagree with a stronger source are set aside. The page segmentation mode was chosen on six scanned pages, where it read 92.1% of the figures, and tested on ten new ones, where it read 68.2%, and then, with the second reading of rupee amounts, on ten more, where the engine read 83.2% (section 11). Poorer scans read worse, and give more "low confidence" exceptions. Cloud OCR was measured on the same pages (91.9% to 97.3%) and nowhere else, and its figure lists were written by one reader.
- The time estimate is not a measured study.
- The optional language model features beyond 18 requests on the reference case, run at effort medium and at effort max, and 53 on the three IPOs of round E, run at effort max only: 45 passed, 48 when the saved replies are scored with the checks as changed by round E's fixes, and no wrong value got through the checks (section 7). Of the five that still failed, sent again after the fixes, four passed; those are the only live tests of the changed page search and checks (two of the five were page searches). The checks catch a quote that is not on its page and a figure, scale or date that is not in the quote; they cannot tell whether an answer is complete, and a model can cite differently from one run to the next. No live model request was sent for round F, and none since the page search was changed to three merged searches and the example in the lookup prompt was replaced by a made-up one (section 12); the live results above are for the earlier search and wording.
