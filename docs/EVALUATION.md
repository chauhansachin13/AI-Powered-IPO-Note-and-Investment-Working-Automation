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

The gold set also records one known OCR misread. The Jansatta (Hindi) advertisement prints an average peer P/E of 81.62, and OCR reads it as 84.62. The page image confirms 81.62. The test expects that reading to be set aside as a misread, because the RHP, read from its text layer, states 81.62. It must not become a conflict, and it must not be used.

**Result: 102/102 values read correctly, 102/102 citing the expected page.**

Coverage beyond the gold set is reported from the whole field catalogue: 350 fields, 331 applicable, 320 with a value, 211 confirmed by two independent sources. Missing: 1 critical field (post-issue promoter holding, not stated in the documents; a calculation is offered, not filled in) and 3 non-critical fields. Mandatory coverage is 98.7%.

## 2. Numerical accuracy

Two independent checks:

- **Re-derived by hand.** 24 calculations are written in the gold file as plain arithmetic from the gold inputs, for example `Math.floor(200000000 / 700 / 21) * 21` for the shares the bank can apply for in whole lots. The engine's unrounded value must equal the arithmetic to within 1e-9 relative. These cover market capitalisation, P/E and P/B at the cap, offer size, proposed shares and investment, bank holding, promoter and public float after the issue, EBITDA and its margin, growth and CAGR, the anchor book, all limit utilisations, the age of the exposure data and the stop-loss price. **24/24.**
- **Issuer-reported figures.** Where the RHP reports a KPI (EBITDA, margins, ROE, ROCE, growth, working capital days, NAV, P/E), the engine recalculates it from the statements. The result must agree at the precision the issuer printed. **43/43.**

The IPO Working repeats every calculation as a live Excel formula. The test opens the generated xlsx and recomputes every formula with a small formula evaluator (tests/helpers/xlformula.ts). Each one must equal the engine value, and each policy row's "agrees" column must say yes. The test then changes the proposed amount and the bid price in the Parameters sheet and checks that the share count recalculates.

Guards are tested too. The operating cash flow to EBITDA ratio for the June quarter has a negative EBITDA, so it is refused as *negative denominator*. Growth for the 3-month stub against a 12-month year is refused as *non-comparable period*. FY2024 growth is refused as *missing input*, because FY2023 is not in the RHP. Each refusal is listed as an "unsupported calculation" exception. None is filled with a number.

## 3. Traceability

Every value in use must cite a document that was ingested and a page inside it. For readings taken from text by a pattern, the quoted line must appear on that page. Spreadsheet and snapshot values cite their sheet and cell or their JSON field instead. List and table fields cite the rows they summarise. **100% of 320 values.** Reviewer corrections and analyst inputs must carry a reason and a source. The original readings stay attached to the field.

## 4. Policy compliance

The 13 rules are evaluated in two scenarios. The expected status of each rule is in the gold file:

- **Pre-bid, 14 Oct 2026** (after the anchor allocation, before bidding), proposing ₹20 crore at the cap in the QIB category. R6, the industry IPO limit, **fails**: Aerospace and Defence would reach ₹52.00 crore against a ₹50 crore limit. R7, the stop-loss, is **conditional** (a trigger price of ₹665 is set from the ₹700 acquisition price). Everything else passes.
- **Post-listing review, 4 Dec 2026.** R13 **fails** because the exposure summary is older than 45 days. R6 and R8 to R12 move to **manual review**, because they depend on that stale data. The overall conclusion is withheld.

Each rule must also show that its threshold and clause were read from the policy text. The clause text must appear on the cited policy page. **26/26 statuses as expected.**

## 5. Note sections filled

The Mainboard template has 16 applicable sections. A section counts as filled when it has its required facts, calculations or tables. **15 of 16 (93.8%).** The one section not filled is the analyst's recommendation, which VeriIPO leaves to the analyst on purpose. *Key risks* is filled, but it lists the litigation summary as missing. *Market information* applies only after listing, so it is not counted before bidding.

## 6. Time saved (estimate)

There is no measured baseline from the bank's desk, so the gain is an estimate with stated assumptions. The report prints the assumptions, and they can be changed on the command line.

- **Done by hand:** finding, entering and noting the page of each value (2 minutes × 320); building and checking each calculation (2 minutes × 129); reading a policy clause and recording the check (6 minutes × 13); drafting each note section (15 minutes × 16). About 20 hours.
- **With VeriIPO:** the measured machine time (about 4.4 minutes including OCR), plus people working through each open exception (4 minutes × 16), approving each section (3 minutes × 16) and spot-checking 10% of the values against the page (1 minute × 32). About 2.5 hours.

Estimated gain: about 88%. If the manual times were half of those assumed, the gain would still be about 76%. Writing the recommendation is the analyst's work in both cases, so it is not counted.

## 7. The optional language model features

The language model features are not part of the six targets: no number in the results above comes from a model. Their checks are tested in `tests/ai.test.ts` (35 tests):

- **The checks themselves**, on fixed text: a quoted passage is found on its page even with different line breaks, dashes, quotes or letter case, and a passage that is not there is rejected; figures compare by value (1,21,74,046 equals 12,174,046), labels such as FY2026 or S1 are not figures, and a figure no source contains is flagged; dates in the forms Indian offer documents use; the scale of an amount.
- **The data boundary.** The page file of the reference case holds public documents only, documents taken out of a case are not searched, and a request sends no internal document. Sections that use internal data, and the summary, policy, exceptions and recommendation sections, are never drafted. Narrative a person wrote is not sent.
- **The model calls**, with the real Anthropic SDK against a local stand-in for the Messages API that streams replies with citations, as the API does. The tests use the real public pages of the case. A correct cited answer passes; a quote that is not on its page, a figure not in any quote, and an answer with no citation fail. *Find with AI* proposes the FY2024 net asset value per share (₹45.77, RHP page 409 or 433) and FY2025 borrowings (₹781.35 million, converted to rupees); the same answer with the scale given as crore, a figure not in the quote, a date not in the quote, and NOT FOUND are all refused. A draft with a figure that is not in the section is flagged. Errors (refusal, cut-off answer, wrong key, unknown model, bad request, stop) come back as plain messages, and a server-side fallback is reported with the model that answered.

What these tests do not show is how good a live model's answers are. That needs a scored question set and an API key, and it is listed as a next step.

## What is not measured here

- Other IPOs. The gold set covers one case. The extractors rely on the RHP's standard SEBI ICDR structure, but a new issuer's layout can still break a pattern. Such a field shows up as missing, never as a wrong value, and that is the failure mode the design aims for.
- OCR on other scans. The OCR readings here are checked against the page images, and readings below 0.9 confidence that disagree with a stronger source are set aside. Poorer scans will give more "low confidence" exceptions.
- The time estimate is not a measured study.
- Answer quality of the optional language model features with a live model (see section 7).
