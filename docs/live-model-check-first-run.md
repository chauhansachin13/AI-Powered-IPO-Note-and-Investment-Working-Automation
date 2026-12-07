# Live model check: Claude Opus 5.5

Run by `npm run eval:ai` on 2026-12-07 against api.anthropic.com, on the reference case's public pages (598 pages).

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | no (0 quotes not on page, 1 figures unsupported) | yes | no | The price band is **Rs. 665 to Rs. 700 per Equity Share**. The Face Value Rs. 2 per Equity Share Price Range Rs. 665 to Rs. 700 per Equity S |
| What is the minimum bid lot, in equity shares? | yes | yes | yes | The minimum bid lot is **21 Equity Shares**. The NSE security parameters list the Lot size 21 Equity shares and in multiples thereof Minimum |
| What were the revenue from operations and the restated profit for the year in fiscal 2026? | yes | yes | yes | For Fiscal 2026 (year ended March 31, 2026), according to the red herring prospectus: - **Revenue from operations:** ₹ 3,626.48 million. Rev |
| At what price were equity shares allocated to anchor investors? | yes | yes | yes | The anchor allocation price was **₹700.00 per Equity Share**. On October 14, 2026, the Board, in consultation with the BRLMs, has finalized  |
| What is the face value of each equity share? | yes | yes | yes | The face value of each equity share is **₹2**. The red herring prospectus states that the face value of each Equity Share is ₹2 each. This i |
| What is the long-term credit rating of the company and its outlook? | yes | yes | yes | As on the date of the RHP, the rating applies to the company's **banking facilities** rather than to the company as an issuer: our banking f |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| issue.priceBandHigh | 700 | 665 (printed 665) | yes | no | - |
| issue.lotSize | 21 | 21 (printed 21) | no | no (right value, check failed) | The figure 21 is not in the quoted passage |
| issue.faceValue | 2 | 2 (printed 2) | yes | yes | - |
| fin.revenue@FY2026 | 3,62,64,80,000 | 3,62,64,80,000 (printed 3,626.48) | yes | yes | - |
| fin.pat@FY2026 | 50,88,00,000 | 50,88,00,000 (printed 508.80) | yes | yes | - |
| fin.epsDiluted@FY2026 | 8.88 | 8.88 (printed 8.88) | yes | yes | - |
| cap.preIssueShares | 5,72,82,100 | 5,72,82,100 (printed 57,282,100) | yes | yes | - |
| anchor.price | 700 | 700 (printed 700.00) | yes | yes | - |
| issue.openDate | 2026-10-15 | 2026-10-15 (printed Thursday, October 15, 2026) | yes | yes | - |
| val.peerPeAvg | 81.62 | 81.62 (printed 81.62) | yes | yes | - |

## Draft a section narrative

| Section | Figures | Unsupported figures | Pass |
|---|---|---|---|
| Issue structure | 28 | none | yes |
| Valuation and peer comparison | 16 | none | yes |

## Summary

- Ask: 5/6 answers verified and complete.
- Find: 8/10 values proposed correctly and verified.
- Draft: 2/2 narratives with every figure from the section's facts.
- Model that answered: claude-opus-5-5. Tokens: 3,22,233 input, 7,472 output (output includes thinking). Cost at list prices: US$1.44. Time: 78 s.

