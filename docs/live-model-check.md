# Live model check: Claude Opus 5.5

Run by `npm run eval:ai` on 2026-12-07 against api.anthropic.com, on the reference case's public pages (598 pages).

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | yes | yes | yes | The price band is **Rs. 665 to Rs. 700 per Equity Share**. The NSE security parameters (dated 2026-10-12) list a Face Value Rs. 2 per Equity |
| What is the minimum bid lot, in equity shares? | yes | yes | yes | The minimum bid lot is **21 Equity Shares, and in multiples thereof**, according to the NSE security parameters. - Both the pre-anchor and p |
| What were the revenue from operations and the restated profit for the year in fiscal 2026? | yes | yes | yes | For Fiscal 2026 (year ended March 31, 2026), on a restated consolidated basis: - **Revenue from operations:** ₹ 3,626.48 million. Revenue fr |
| At what price were equity shares allocated to anchor investors? | error | - | no | - |
| What is the face value of each equity share? | yes | yes | yes | The face value of each equity share is **₹2**. The RHP states that the face value of each Equity Share is ₹2 each, and the Offer is of up to |
| What is the long-term credit rating of the company and its outlook? | yes | yes | yes | As on the date of the RHP, the company's long-term rating is **BBB+ with a Stable outlook**, assigned by Crisil Ratings Limited. As on the d |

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
| Issue structure | 23 | none | yes |
| Valuation and peer comparison | 18 | none | yes |

## Summary

- Ask: 5/6 answers verified and complete.
- Find: 10/10 values proposed correctly and verified.
- Draft: 2/2 narratives with every figure from the section's facts.
- Model that answered: claude-opus-5-5. Tokens: 2,91,545 input, 6,980 output (output includes thinking). Cost at list prices: US$1.31. Time: 502 s.
- Requests that failed: 1 (At what price were equity shares allocated to anchor investors?: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.).

