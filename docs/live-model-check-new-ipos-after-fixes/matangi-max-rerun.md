# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case matangi` on 2026-12-08 against api.anthropic.com, on the public pages of Matangi Rubber Limited - IPO appraisal (new case, not used to build the engine) (514 pages), with adaptive thinking at effort max.

Only this request was sent (`--item`), from the 18 of a full run: find: cap.preIssueShares.

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| cap.preIssueShares | 2,28,55,450 | 2,28,55,450 (printed 2,28,55,450) | yes | yes | - |

## Summary

- Find: 1/1 values proposed correctly and verified.
- Model that answered: claude-opus-5-5. Tokens: 15,884 input, 1,970 output (output includes thinking). Cost at list prices: US$0.10. Time: 18 s.

