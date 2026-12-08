# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case ajpack` on 2026-12-08 against api.anthropic.com, on the public pages of A J Packaging Limited - SME IPO appraisal (new case, not used to build the engine) (421 pages), with adaptive thinking at effort max.

Only these 3 requests were sent (`--item`), from the 18 of a full run: ask: What is the price band of the offer?; find: anchor.price; find: val.peerPeAvg.

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | yes | yes | yes | The price band is **₹175 to ₹180 per Equity Share**, as given in the price band advertisement (Jansatta, 23 Nov 2026). The advertisement sta |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| anchor.price | 180 | 180 (printed 180) | yes | yes | - |
| val.peerPeAvg | 34.17 | 34.17 (printed 34.17) | yes | yes | - |

## Summary

- Ask: 1/1 answers verified and complete.
- Find: 2/2 values proposed correctly and verified.
- Model that answered: claude-opus-5-5. Tokens: 1,09,969 input, 18,107 output (output includes thinking). Cost at list prices: US$0.80. Time: 156 s.

