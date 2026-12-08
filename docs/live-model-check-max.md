# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai` on 2026-12-08 against api.anthropic.com, on the reference case's public pages (598 pages), with adaptive thinking at effort max.

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | yes | yes | yes | The price band is Rs. 665 to Rs. 700 per Equity Share, according to NSE's pre-anchor security parameters dated 12 Oct 2026. The figure comes |
| What is the minimum bid lot, in equity shares? | yes | yes | yes | The minimum bid lot is **21 Equity Shares**. This figure comes from the NSE issue information, not the RHP. - **NSE notices:** Both the pre- |
| What were the revenue from operations and the restated profit for the year in fiscal 2026? | yes | yes | yes | For **Fiscal 2026 (year ended March 31, 2026)**, the RHP reports: - **Revenue from operations:** ₹3,626.48 million - **Restated profit for t |
| At what price were equity shares allocated to anchor investors? | yes | yes | yes | Anchor Investors were allocated shares at an **Anchor Investor Allocation Price of ₹700.00/- per Equity Share**. - **Allocation:** The Board |
| What is the face value of each equity share? | yes | yes | yes | The face value of each Equity Share is **₹2**. - **Red herring prospectus (S1, rank 1):** The Offer Structure states that the face value of  |
| What is the long-term credit rating of the company and its outlook? | yes | yes | yes | The long-term rating is **BBB+/Stable** from Crisil Ratings Limited: BBB+ is the rating and Stable is the outlook. As on the date of this RH |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| issue.priceBandHigh | 700 | 700 (printed 700) | yes | yes | - |
| issue.lotSize | 21 | 21 (printed 21) | yes | yes | - |
| issue.faceValue | 2 | 2 (printed 2) | yes | yes | - |
| fin.revenue@FY2026 | 3,62,64,80,000 | 3,62,64,80,000 (printed 3,626.48) | yes | yes | - |
| fin.pat@FY2026 | 50,88,00,000 | 50,88,00,000 (printed 508.80) | yes | yes | - |
| fin.epsDiluted@FY2026 | 8.88 | 8.88 (printed 8.88) | yes | yes | - |
| cap.preIssueShares | 5,72,82,100 | 5,72,82,100 (printed 57,282,100) | yes | yes | - |
| anchor.price | 700 | 700 (printed 700.00) | yes | yes | - |
| issue.openDate | 2026-10-15 | 2026-10-15 (printed October 15, 2026) | yes | yes | - |
| val.peerPeAvg | 81.62 | 81.62 (printed 81.62) | yes | yes | - |

## Draft a section narrative

| Section | Figures | Unsupported figures | Pass |
|---|---|---|---|
| Issue structure | 28 | none | yes |
| Valuation and peer comparison | 18 | none | yes |

## Summary

- Ask: 6/6 answers verified and complete.
- Find: 10/10 values proposed correctly and verified.
- Draft: 2/2 narratives with every figure from the section's facts.
- Model that answered: claude-opus-5-5. Tokens: 3,37,695 input, 1,09,672 output (output includes thinking). Cost at list prices: US$3.54. Time: 922 s.

