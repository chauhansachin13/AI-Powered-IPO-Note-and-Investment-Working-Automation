# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case swara` on 2026-12-08 against api.anthropic.com, on the public pages of Swara Baby Products Limited - IPO appraisal (new case, not used to build the engine) (614 pages), with adaptive thinking at effort max.

Not asked to find, because the case has no such value: val.peerPeAvg.

Only this request was sent (`--item`), from the 18 of a full run: find: cap.preIssueShares.

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|
| cap.preIssueShares | 24,42,84,747 | 24,42,84,747 (printed 244,284,747) | no | no (right value, check failed) | The answer cites no passage, so the value cannot be traced to a page; The figure 244,284,747 is not in the quoted passage |

## Summary

- Find: 0/1 values proposed correctly and verified.
- Model that answered: claude-opus-5-5. Tokens: 19,373 input, 1,214 output (output includes thinking). Cost at list prices: US$0.10. Time: 12 s.

