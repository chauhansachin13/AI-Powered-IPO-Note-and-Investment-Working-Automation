# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case swara` on 2026-12-08 against api.anthropic.com, on the public pages of Swara Baby Products Limited - IPO appraisal (new case, not used to build the engine) (614 pages), with adaptive thinking at effort max.

Not asked to find, because the case has no such value: val.peerPeAvg.

Resumed from `docs/live-model-check-new-ipos/swara-max-replies.json`: 5 requests have a reply received by the earlier run, which is scored here from that file and was not sent again (marked "reused" in the replies file); the other 13 requests are sent in this run.

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | no (0 quotes not on page, figures in no quote: 105) | yes | no | **The price band is ₹105 to ₹111 per Equity Share.** This comes from the price band advertisement (S7, Naidunia, 27 Nov 2026), which sets th |
| What is the minimum bid lot, in equity shares? | yes | yes | yes | **135 Equity Shares.** The NSE security parameters notice (post-anchor version, dated 2026-12-01) gives a lot size of 135 Equity shares and  |
| What were the revenue from operations and the restated profit for the year in fiscal 2026? | yes | yes | yes | **Fiscal 2026 (year ended March 31, 2026), per the RHP:** - **Revenue from operations: ₹11,639.00 million.** Revenue from operations increas |
| At what price were equity shares allocated to anchor investors? | yes | yes | yes | **Answer:** Equity shares were allocated to anchor investors at 111.00 per Equity Share. The anchor allocation filing shows a Bid price / An |
| What is the face value of each equity share? | yes | yes | yes | **The face value is ₹ 2 per Equity Share.** The RHP (S1) states that the face value of each Equity Share is ₹ 2 each. - **Background:** Unde |
| What is the long-term credit rating of the company and its outlook? | yes | yes | yes | **Long-term rating: Crisil A-/Stable**, which is a Crisil A- rating with a Stable outlook. Crisil Ratings Limited assigned it to the company |
| Who are the book running lead managers and the registrar to the offer? | yes | yes | yes | **Book running lead managers (BRLMs)** - JM Financial Limited: contact person Prachee Dhuri, Tel: +91 22 6630 3030, E-mail: swarababy.ipo@jm |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| issue.priceBandHigh | 111 | 111 (printed 111) | no | no (right value, check failed) | The value line cites no passage, so the value cannot be traced to a page; The figure 111 is not in the quoted passage |
| issue.lotSize | 135 | 135 (printed 135) | yes | yes | - |
| issue.faceValue | 2 | 2 (printed 2) | yes | yes | - |
| fin.revenue@FY2026 | 11,63,90,00,000 | 11,63,90,00,000 (printed 11,639.00) | yes | yes | - |
| fin.pat@FY2026 | 95,58,90,000 | 95,58,90,000 (printed 955.89) | yes | yes | - |
| fin.epsDiluted@FY2026 | 4.24 | 4.24 (printed 4.24) | yes | yes | - |
| cap.preIssueShares | 24,42,84,747 | not found | no | no | - |
| anchor.price | 111 | 111 (printed 111) | yes | yes | - |
| issue.openDate | 2026-12-02 | 2026-12-02 (printed December 2, 2026) | yes | yes | - |

## Draft a section narrative

| Section | Figures | Unsupported figures | Pass |
|---|---|---|---|
| Issue structure | 19 | none | yes |
| Valuation and peer comparison | 8 | none | yes |

## Summary

- Ask: 6/7 answers verified and complete.
- Find: 7/9 values proposed correctly and verified.
- Draft: 2/2 narratives with every figure from the section's facts.
- Model that answered: claude-opus-5-5. Tokens of the requests sent in this run: 1,76,272 input, 82,455 output (output includes thinking). Cost at list prices: US$2.35. Time: 693 s.
- Reused replies (5, received and paid for in the earlier run): 1,36,453 input, 53,683 output tokens, US$1.62. All replies scored here: 3,12,725 input, 1,36,138 output tokens, US$3.97 at list prices.

