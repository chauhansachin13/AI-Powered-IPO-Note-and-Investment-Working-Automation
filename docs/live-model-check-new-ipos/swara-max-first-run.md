# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case swara` on 2026-12-08 against api.anthropic.com, on the public pages of Swara Baby Products Limited - IPO appraisal (new case, not used to build the engine) (614 pages), with adaptive thinking at effort max.

Not asked to find, because the case has no such value: val.peerPeAvg.

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | no (0 quotes not on page, figures in no quote: 105) | yes | no | **The price band is ₹105 to ₹111 per Equity Share.** This comes from the price band advertisement (S7, Naidunia, 27 Nov 2026), which sets th |
| What is the minimum bid lot, in equity shares? | yes | yes | yes | **135 Equity Shares.** The NSE security parameters notice (post-anchor version, dated 2026-12-01) gives a lot size of 135 Equity shares and  |
| What were the revenue from operations and the restated profit for the year in fiscal 2026? | yes | yes | yes | **Fiscal 2026 (year ended March 31, 2026), per the RHP:** - **Revenue from operations: ₹11,639.00 million.** Revenue from operations increas |
| At what price were equity shares allocated to anchor investors? | yes | yes | yes | **Answer:** Equity shares were allocated to anchor investors at 111.00 per Equity Share. The anchor allocation filing shows a Bid price / An |
| What is the face value of each equity share? | yes | yes | yes | **The face value is ₹ 2 per Equity Share.** The RHP (S1) states that the face value of each Equity Share is ₹ 2 each. - **Background:** Unde |
| What is the long-term credit rating of the company and its outlook? | error | - | no | - |
| Who are the book running lead managers and the registrar to the offer? | error | - | no | - |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| issue.priceBandHigh | 111 | error | - | no | - |
| issue.lotSize | 135 | error | - | no | - |
| issue.faceValue | 2 | error | - | no | - |
| fin.revenue@FY2026 | 11,63,90,00,000 | error | - | no | - |
| fin.pat@FY2026 | 95,58,90,000 | error | - | no | - |
| fin.epsDiluted@FY2026 | 4.24 | error | - | no | - |
| cap.preIssueShares | 24,42,84,747 | error | - | no | - |
| anchor.price | 111 | error | - | no | - |
| issue.openDate | 2026-12-02 | error | - | no | - |

## Draft a section narrative

| Section | Figures | Unsupported figures | Pass |
|---|---|---|---|
| Issue structure | error | - | no |
| Valuation and peer comparison | error | - | no |

## Summary

- Ask: 4/7 answers verified and complete.
- Find: 0/9 values proposed correctly and verified.
- Draft: 0/2 narratives with every figure from the section's facts.
- Model that answered: claude-opus-5-5. Tokens: 1,36,453 input, 53,683 output (output includes thinking). Cost at list prices: US$1.62. Time: 9713 s.
- Requests that failed: 13 (What is the long-term credit rating of the company and its outlook?: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; Who are the book running lead managers and the registrar to the offer?: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; issue.priceBandHigh: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; issue.lotSize: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; issue.faceValue: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; fin.revenue@FY2026: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; fin.pat@FY2026: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; fin.epsDiluted@FY2026: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; cap.preIssueShares: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; anchor.price: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; issue.openDate: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; Issue structure: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.; Valuation and peer comparison: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.).

