# Live model check: Claude Opus 5.5, effort max

Run by `npm run eval:ai -- --case ajpack` on 2026-12-08 against api.anthropic.com, on the public pages of A J Packaging Limited - SME IPO appraisal (new case, not used to build the engine) (421 pages), with adaptive thinking at effort max.

## Ask the documents

| Question | Verified | Expected figures present | Pass | Answer (start) |
|---|---|---|---|---|
| What is the price band of the offer? | error | - | no | - |

## Find a missing value

| Field | Gold | Proposed | Verified | Pass | Checks failed |
|---|---|---|---|---|---|

## Draft a section narrative

| Section | Figures | Unsupported figures | Pass |
|---|---|---|---|

## Summary

- Ask: 0/1 answers verified and complete.
- Find: 0/0 values proposed correctly and verified.
- Draft: 0/0 narratives with every figure from the section's facts.
- Model that answered: -. Tokens: 0 input, 0 output (output includes thinking). Cost at list prices: US$0.000. Time: 1 s.
- Requests that failed: 1 (What is the price band of the offer?: connection: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site.).
- Stopped at the first request, which failed: Could not reach api.anthropic.com. Check the base URL and the network. A bank gateway must allow requests from this site. Nothing more was sent.

