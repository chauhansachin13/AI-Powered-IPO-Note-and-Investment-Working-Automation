# Accuracy work before the finale: progress

The work packages are in `docs/accuracy-kit/MASTER_PROMPT.md` (kept beside the repository, not in git). A new session reads this file first and continues with the first package that is not done.

Cost limit for live language model runs: **US$15 a run**. A live run needs `ANTHROPIC_API_KEY`; without it the stand-in API from the tests is used and the live figure is marked pending.

## Status

| Package | What | Status | Notes |
|---|---|---|---|
| WP0 | Rules, gate, baseline, this file | done (13 Dec) | Gate passes; baseline in `docs/accuracy-baseline.json` |
| WP1 | A section map that cannot fail silently | todo | Partly in place since `fb68133`: chapters are also found from page headings when the contents list cannot be followed. Still to check or build: PDF bookmarks, the whole-document fallback with a "Section not found" exception, the Document health panel and report line, the two tests named in the package |
| WP2 | Second readers on SEBI's summary tables | todo | |
| WP3 | Fill the gaps with checked AI readings | todo | Page search for the lookup is already fused from three searches (`fb68133`) |
| WP4 | A second reading of single-source critical values | todo | Item 4 (verified precision in the holdout report) is done in `abcef5a` |
| WP5 | A complete IC note on any IPO | todo | Since `abcef5a` a document's own statement that something does not exist (no promoter, no listed peers) fills its fields as not applicable |
| WP6 | A policy reader for a policy we did not write | todo | |
| WP7 | A review queue cleared in 15 minutes | todo | |
| WP8 | Read scanned pages twice | todo | Measured on 13 Dec (section 12 of EVALUATION.md, to be written): sparse mode for whole pages lowers the held-out score, binarisation and larger renders read fewer figures; a second reading of rupee amounts and optional cloud OCR are in place |
| WP9 | New first-run rounds | waiting for people | Round F (three Mainboard IPOs of 13 Dec) was run on a frozen engine: first run 166/201, after fixes 200/201. Its answer keys were written by one reader and not checked by a second. People still choose and key the next round; checklist to be written |
| WP10 | The bank's data package | waiting for people | `data/package/` does not exist |
| WP11 | Measured time saving | todo | Needs people for the timed trial |
| WP12 | Compare versions | todo | |
| WP13 | Ready for the live test | todo | |

## Baseline (13 Dec 2026, commit `abcef5a` plus the kit)

Measured by `node scripts/accuracy-gate.mjs`: type check, 309 tests, `npm run eval`, `npm run holdout` on twelve cases.

Tonbo (reference case): gold values 102/102; calculations 24/24; issuer figures 44/44; traceability 100% (323 values); policy outcomes 26/26; note sections 93.8%; productivity estimate 88.1%.

| Held-out case | Gold values right | Wrong while reliable | Note sections | Calculations | Critical fields missing |
|---|---|---|---|---|---|
| ajpack | 77/77 | 0 | 86.7% | 94 | 6 |
| atomberg | 65/65 | 0 | 87.5% | 73 | 4 |
| crystal | 78/79 | 0 | 87.5% | 126 | 3 |
| eaaa | 68/68 | 0 | 81.3% | 121 | 4 |
| fibe | 66/66 | 0 | 93.8% | 111 | 1 |
| foodlink | 71/71 | 0 | 81.3% | 86 | 3 |
| lalbaba | 69/70 | 0 | 93.8% | 101 | 1 |
| mahacoal | 75/76 | 0 | 81.3% | 116 | 7 |
| matangi | 75/75 | 0 | 68.8% | 79 | 7 |
| maxwell | 68/68 | 0 | 80.0% | 118 | 7 |
| swara | 71/71 | 0 | 87.5% | 97 | 3 |
| watrana | 71/72 | 0 | 73.3% | 82 | 8 |
| all twelve | 854/858 (99.5%) | 0 | | | |

These are after-fix figures on development data. The estimate for an IPO never seen is the first run: 56.6% (round D), 57.8% (round E), 82.6% (round F, 166/201, 1 wrong while presented as reliable).

## Log

- **13 Dec 2026.** WP0. Kit copied in; rules, Stop hook and the `data/package/` ignore entry set up; the gate ran without any change to its parsing and passed on the first run; baseline recorded. Nothing failed before any code change.
