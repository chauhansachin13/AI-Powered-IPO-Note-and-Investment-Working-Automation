# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case ajpack` on 2026-12-08 against api.anthropic.com, on the public pages of A J Packaging Limited - SME IPO appraisal (new case, not used to build the engine) (421 pages), with adaptive thinking at effort max.

Resumed from `docs/live-model-check-new-ipos/ajpack-max-replies.json`: 0 requests have a reply received by the earlier run, which is scored here from that file and was not sent again (marked "reused" in the replies file); the other 18 requests are sent in this run.

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | no (0 quotes not on page, figures in no quote: 175) | yes | no | **The price band is not legible in the attached pages.** The red herring prospectus leaves it blank: The Floor Price of the Equity Shares is |
| What is the minimum bid lot, in equity shares? | yes | yes | yes | **800 Equity Shares**, according to the NSE issue parameters. The red herring prospectus (RHP) does not state the figure. - Both the pre-anc |
| What were the revenue from operations and the restated profit for the year in fiscal 2026? | yes | yes | yes | For fiscal 2026 (year ended March 31, 2026), on a restated **standalone** basis: - **Revenue from operations:** ₹22,303.06 lakhs - **Restate |
| At what price were equity shares allocated to anchor investors? | yes | yes | yes | The anchor investors were allocated at **180/- per equity share**. Each anchor investor row on the attached page of the anchor allocation fi |
| What is the face value of each equity share? | yes | yes | yes | The face value is **₹ 10/- per equity share**, and the attached pages agree on this. - **Red herring prospectus (Terms of the Offer):** The  |
| Who are the book running lead managers and the registrar to the offer? | yes | yes | yes | **Book Running Lead Manager** Only one BRLM is named. - The RHP says the Book Running Lead Manager in this case being D & A Financial Servic |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| issue.priceBandHigh | 180 | 180 (printed 180) | yes | yes | - |
| issue.lotSize | 800 | 800 (printed 800) | yes | yes | - |
| issue.faceValue | 10 | 10 (printed 10) | yes | yes | - |
| fin.revenue@FY2026 | 2,23,03,06,000 | 2,23,03,06,000 (printed 22,303.06) | yes | yes | - |
| fin.pat@FY2026 | 7,91,12,000 | 7,91,12,000 (printed 791.12) | yes | yes | - |
| fin.epsDiluted@FY2026 | 10.2 | 10.2 (printed 10.20) | yes | yes | - |
| cap.preIssueShares | 77,55,245 | 77,55,245 (printed 77,55,245) | yes | yes | - |
| anchor.price | 180 | 180 (printed 180) | no | no (right value, check failed) | The value line cites no passage, so the value cannot be traced to a page; The figure 180 is not in the quoted passage |
| issue.openDate | 2026-12-01 | 2026-12-01 (printed December 01, 2026) | yes | yes | - |
| val.peerPeAvg | 34.17 | 34.17 (printed 34.17) | no | no (right value, check failed) | The value line cites no passage, so the value cannot be traced to a page; The figure 34.17 is not in the quoted passage |

## Draft a section narrative

| Section | Figures | Unsupported figures | Pass |
|---|---|---|---|
| Issue structure | 18 | none | yes |
| Valuation and peer comparison | 9 | none | yes |

## Summary

- Ask: 5/6 answers verified and complete.
- Find: 8/10 values proposed correctly and verified.
- Draft: 2/2 narratives with every figure from the section's facts.
- Model that answered: claude-opus-5-5. Tokens of the requests sent in this run: 4,39,666 input, 1,24,093 output (output includes thinking). Cost at list prices: US$4.24. Time: 1045 s.

