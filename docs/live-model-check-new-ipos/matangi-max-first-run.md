# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case matangi` on 2026-12-08 against api.anthropic.com, on the public pages of Matangi Rubber Limited - IPO appraisal (new case, not used to build the engine) (514 pages), with adaptive thinking at effort max.

The extractors did not create these fields at all (no financial statement period was read), so they were asked for as empty fields, built the way the engine builds a missing field: fin.revenue@FY2026, fin.pat@FY2026, fin.epsDiluted@FY2026.

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | yes | yes | yes | Per NSE's pre-anchor security parameters for the IPO, the Price Range is Rs. 163 to Rs. 172 per Equity Shares, with a Face Value of Rs. 10 p |
| What is the minimum bid lot, in equity shares? | yes | yes | yes | The minimum bid lot is **87 Equity Shares, and in multiples of 87 Equity Shares thereafter**. - **NSE notices:** Both the pre-anchor (23 Nov |
| What were the revenue from operations and the restated profit for the year in fiscal 2026? | yes | yes | yes | Both figures are on a restated consolidated basis: - **Revenue from operations:** ₹12,975.96 lakhs in Fiscal 2026 (consolidated) - **Profit  |
| At what price were equity shares allocated to anchor investors? | yes | yes | yes | **Rs. 172.00 per share.** According to the anchor allocation filing (S3), the Board of Directors, at its meeting held on November 30, 2026,  |
| What is the face value of each equity share? | yes | yes | yes | The face value is **₹10 per equity share**. - **Terms of the Offer (red herring prospectus):** The face value of each Equity Share is ₹10 an |
| Who are the book running lead managers and the registrar to the offer? | yes | yes | yes | Only one book running lead manager is named in the attached pages, along with one registrar: - **Book Running Lead Manager:** The Book Runni |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| issue.priceBandHigh | 172 | 172 (printed 172) | yes | yes | - |
| issue.lotSize | 87 | 87 (printed 87) | yes | yes | - |
| issue.faceValue | 10 | 10 (printed 10) | yes | yes | - |
| fin.revenue@FY2026 | 1,29,75,96,000 | 1,29,75,96,000 (printed 12,975.96) | yes | yes | - |
| fin.pat@FY2026 | 22,32,98,000 | 22,32,98,000 (printed 2,232.98) | yes | yes | - |
| fin.epsDiluted@FY2026 | 10.36 | 10.36 (printed 10.36) | yes | yes | - |
| cap.preIssueShares | 2,28,55,450 | not found | no | no | - |
| anchor.price | 172 | 172 (printed 172.00) | yes | yes | - |
| issue.openDate | 2026-12-01 | 2026-12-01 (printed December 01, 2026) | no | no (right value, check failed) | The value line cites no passage, so the value cannot be traced to a page; The date December 01, 2026 is not in the quoted passage |
| val.peerPeAvg | 23.53 | 23.53 (printed 23.53) | yes | yes | - |

## Draft a section narrative

| Section | Figures | Unsupported figures | Pass |
|---|---|---|---|
| Issue structure | 16 | none | yes |

## Summary

- Ask: 6/6 answers verified and complete.
- Find: 8/10 values proposed correctly and verified.
- Draft: 1/1 narratives with every figure from the section's facts.
- Model that answered: claude-opus-5-5. Tokens: 2,97,287 input, 1,25,414 output (output includes thinking). Cost at list prices: US$3.70. Time: 1049 s.

