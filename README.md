# VeriIPO

AI assistant for IPO Workings and Investment Committee (IC) notes, with a source page for every fact.

AUreka Hackathon by AU Small Finance Bank, problem statement UC2: *AI-Powered IPO Note and Investment Working Automation*. Reference case: the Tonbo Imaging India Limited IPO.

Team: Sachin Chauhan, Nishaad Gangal, Sriyansh Sharma and Dakshi Arora.

**Live demo:** https://aureka-veriipo.azurewebsites.net (Azure App Service; the same build is also at https://nice-flower-027e24600.3.azurestaticapps.net, the address Azure Static Web Apps chose). It runs in the browser; documents are not uploaded to a server. The optional language model features send only public page text, and only to the model you connect. The site is on Azure only: the copy on Netlify used until 15 December 2026 is no longer updated. The New case screen offers cloud OCR, off until it is ticked: the scanned pages of documents classed PUBLIC are then read by Azure AI Document Intelligence, and every other page is still read in the browser.

VeriIPO prepares the slow parts of an IPO appraisal for the DCM desk. It reads the offer documents, exchange filings, newspaper advertisements, the Investment Policy and the exposure summary. From them it drafts the IPO Working (Excel) and the IC note (Word and PDF), with an exception report and an audit trail. It supports the decision but never makes or carries out an investment decision: people review, correct and approve every draft.

## Results on the reference case

From `npm run eval` (full report: [docs/evaluation-results.md](docs/evaluation-results.md), method: [docs/EVALUATION.md](docs/EVALUATION.md)).

| Target from the problem statement | Required | Result |
|---|---|---|
| Fields extracted correctly (hand-checked gold set of 102 values) | 95% or more | 100% (102/102) |
| Calculations correct (24 re-derived by hand, 44 issuer-reported figures recalculated) | 100% | 100% |
| Values linked to a source page | 100% | 100% (331 values) |
| Policy checks giving the expected result (13 rules, 2 scenarios) | all | 26/26 |
| IC note sections filled | 90% or more | 100% (18 of 18 applicable) |
| Cross-checks passed | all | 35/35 |
| Mandatory field coverage | 95% or more | 99.3% |
| Time saved on the first draft (estimate, assumptions in the report) | 60% or more | about 88% |

The case has 14 documents and 607 pages; 27 scanned pages are read by OCR. A full run with Dual-View OCR takes about 6 minutes on a laptop (0.9 s from the parse cache). Recomputing the case after a review action takes well under a second.

## Results on new IPOs

The reference case was used to build VeriIPO, so the fair question is how it does on a prospectus it has never read. Since 17 December 2026, 31 new prospectuses (10 Mainboard, 21 SME) were read once each. The answer keys, 1,193 values in all, were written by hand from the PDFs and committed before the engine opened the files (`tests/freshIpos/round3.ts`).

| New prospectuses, in the order they were run | Values | Right on the first run | Wrong |
|---|---|---|---|
| 6 Mainboard | 224 | 208 (92.9%) | 0 |
| 3 SME | 112 | 99 (88.4%) | 1 |
| 4 Mainboard, 4 SME | 314 | 294 (93.6%) | 7 |
| 5 SME | 196 | 192 (98.0%) | 1 |
| 4 SME | 154 | 142 (92.2%) | 4 |
| 5 SME | 193 | 187 (96.9%) | 2 |
| **All** | **1,193** | **1,122 (94.0%)** | **15 (1.3%)** |

The other 56 were left blank, or put to a person where the document prints two figures. One more prospectus was drawn and left out: its file lacks the fonts of its text, so no PDF program shows its words. General fixes were made between the batches, so each row is a first run of the engine as it stood then; scores after the fixes are higher and are not quoted as results on new IPOs. These runs use the prospectus alone. The table further down gives earlier rounds, with all the documents of each IPO.

## Round 3 upgrades: Dual-View Consensus OCR & Algebraic Verification

On top of the earlier rounds, branch `improve/accuracy-research` adds a pure-TypeScript OCR and verification stack (identical in Node and the browser, zero native dependencies, zero extra OCR calls on normal documents):

- **Dual-View Consensus OCR (`src/engine/ocr/preprocess.ts`, `src/engine/pdf/load.ts`, `src/engine/extract/index.ts`).** Pass 1 stays raw Tesseract `PSM 4` (preserves running prose sentences). Pass 2 (already run for `ocr/agree.ts` cross-checking) now runs **thickness-checked thin table-rule removal (`minHorizontal=55`, `minVertical=55`, `darkThreshold=175`, `maxThickness=4`) + sparse-text mode (`PSM 11`)**, keeping the companion `ocrAlt` view only on `ANCHOR_ALLOCATION` and `PRICE_BAND_AD` documents (leaving the original color image untouched for Azure DI cloud OCR, Claude image reading, and the page viewer). Across all 26 hand-listed benchmark pages (`1,754` figures), this lifts raw figure accuracy from **79.4% (`1,392/1,754`) to 87.4% (`1,533/1,754`, +8.0 pp)** — and on held-out `round-f` from **83.1% (`624/751`) to 89.1% (`669/751`, +6.0 pp)** — while `Lalbaba` Anchor jumped from **`59/99` to `94/99`**. `£` was also added to `RUPEE_LOOKALIKES` / `agree.ts`.
- **ROVER Multi-View Row Fusion with Exact Algebraic Oracle (`src/engine/extract/anchorChecked.ts`).** Inspired by ROVER (Fiscus 1997), combines arithmetic-verified anchor allocation rows from Pass 1 and Pass 2 by page and vertical position, accepting a fused table **only** when the non-overlapping rows add up exactly to `openShares`. Unlocks `APPL Containers` (`68/68 = 100.0%`) locally.
- **Bootstrap Residual Skew Estimation (`src/engine/extract/anchorChecked.ts`).** When tight vertical tolerance (`0.7×H`) yields `< 3` matched anchor rows on a slightly skewed scan, bootstraps the slope from `1.6×H` strictly gated by exact `shares × price = amount` arithmetic before re-running at tight tolerance. Unlocks `Mahanadi Coalfields` (`76/76 = 100.0%`) locally with zero extra OCR.
- **Conditional 3rd-Pass Table-Block Rescue (`thin-rules + PSM 6`).** Runs **only** on scanned `ANCHOR_ALLOCATION` letters whose table still fails to add up after Pass 1, Pass 2, `withSecondFigures`, and ROVER fusion (zero overhead on normal letters). Unlocks `Veritas Finance` (`61/61 = 100.0%`) locally (`18/18` rows exact).
- **Self-Consistent Price-Verified Rupee Repair & SEBI ICDR Invariants (`anchor.ts`, `priceBandAd.ts`, `plausibility.ts`).** Strips a leading rupee-lookalike digit from `anchor.price` (e.g. `₹110` misread as `2110`) **only** when an allocation table verifies more rows via `shares × candPrice = amount` (never by share-premium difference alone, which is shift-invariant). Adds `anchorPriceInBand()` to flag any remaining out-of-band anchor price and derived amount as `low-confidence`, and rejects truncated `>2.5×` floor/cap market-cap OCR fragments on price-band ads while keeping valid amounts when an adjacent share column is truncated.
- **General RHP / Exchange / Statement & UI Fixes.** Supports SME Chapter IX line-separated `QIB / INDIVIDUAL INVESTOR / NON-INSTITUTIONAL` portion disclosures, `"Discount of Rs. X ... offered to Eligible Employees"`, `"Cash generated from/(used in) operations (A)"` CFO fallback (strictly gated by trailing `(A)`), marker-less `"Return on Net Worth as per Restated Financial Statements"`, prose promoter holding summary, dotted `(i.c.` / `(i.c..` and displaced `"allocated"` anchor prose guarded by arithmetic consistency, and Life Insurance sub-table guard against mis-indexing as mutual funds. Also renders **Claude Ask** answers via a pure-React markdown formatter (`src/app/ai/markdown.ts`, `RichText.tsx`, fixing raw `**` asterisks) and validates dotted numeric dates (`12.10.2026`) whole (`a06782b`).

### Latest Round 3 Accuracy (100% Local Tesseract.js OCR — No Cloud OCR Needed)

| Suite | Previous (`86538df`) | Round 3 Local Dual-View | Wrong (reliable) | Wrong (flagged) | Notes |
|---|---|---|---|---|---|
| 26-page OCR figure bench (`1,754` figures) | 1,392 (79.4%) | **1,533 (87.4%)** | — | — | **+8.0 pp** overall; held-out `round-f` **83.1% → 89.1%** |
| Tonbo reference case (`102` values) | 102/102 (100.0%) | **102/102 (100.0%)** | 0 | 0 | 24/24 calcs, 44/44 re-derived, 26/26 policy, 35/35 cross-checks |
| All 12 repository dev IPOs (`lalbaba, crystal, mahacoal, watrana, swara, ajpack, atomberg, fibe, eaaa, foodlink, matangi, maxwell`) | 853/858 (99.4%) | **857/858 (99.9%)** | 0 | 0 | All 4 previously missing scanned anchor counts (`lalbaba`, `crystal`, `mahacoal`, `watrana`) solved locally! Only `matangi` (1 real abridged-vs-RHP conflict) differs |
| 7 unseen Dec 2026 IPOs — local OCR (`applcontnr, veritasfin, sfabtech, milegears, acol, ujinpharma, sillverton`) | 458/472 (97.0%) | **467/472 (98.9%)** | 0 | 0 | Beats even `86538df` with Azure DI (`464/472 = 98.3%`); 0 missing schema fields |
| Blind holdout `Svatantra Microfin` (`71` values, Dec 2026 NBFC-MFI) | 59/71 (83.1%), 2 wrong | **71/71 (100.0%)** | 0 | 0 | Initial blind run had `2110` for `₹110`; now **100.0%** local (`38/38` anchor rows exact) |
| **All 20 non-Tonbo IPOs combined** | — | **1,395/1,401 (99.6%)** | **0** | **0** | **99.6% of catalogue fields**; **17 of 21 IPOs (incl. Tonbo) hit 100.0%** (`1,497/1,503` total) |
| Azure DI cached check (`applcontnr, veritasfin`) | 129/129 (100.0%) | **129/129 (100.0%)** | 0 | 0 | Zero regression when cloud OCR is enabled |

Per-case Dec 2026 breakdown (Round 3 local OCR): `applcontnr` **68/68**, `veritasfin` **61/61**, `svatantra` **71/71**, `milegears` **67/67**, `acol` **70/70**, `sfabtech` **64/66** (2 real internal RHP conflicts: p118 KPI table vs p72/p234 Restated P&L for `fin.pat`), `ujinpharma` **64/66** (2 conflicts: real internal RHP date mismatch p549 vs Cover + BRLMs), `sillverton` **73/74** (1 non-catalogue gold key `kpi.debtToEquity`).

## Round 4 upgrades: NBFC Schedule III Division III, Proceeds & Cross-Check Completeness

Round 4 keeps gold extraction at **`1,497/1,503 (99.6%)`, `0` wrong reliable** across all 21 IPOs while raising mandatory-field coverage, section completeness, and cross-check accuracy:

- **NBFC Schedule III Division III Balance Sheets (`src/engine/extract/statements.ts`, `src/engine/resolve/reconcile.ts`, `src/engine/calc/metrics.ts`).** Detects liquidity-order balance sheets across split Asset/Liability tables (`Total financial assets` + `Total financial liabilities` + `Debt securities` / `Borrowings (other than debt securities)` with no current/non-current split), handles wrapped `"Borrowings (other than debt"` captions, picks the table with the most complete borrowing rows per period, sums `fin.totalBorrowings` (`Debt securities` + `Borrowings other than debt securities` + `Subordinated liabilities` + `Deposits`), feeds `totalDebt` directly from `fin.totalBorrowings`, and records format-level `not-applicable` for 9 Division-II-only manufacturing/current-split lines. Also adds plural `"Employees benefit expenses"` for `fin.employeeCost` and `'property, plant and equipment including right of use asset'` for `fin.ppe`.
  - **`Svatantra Microfin`:** mandatory coverage **`69.3% → 80.6% (+11.3 pp)`**, critical missing **`12 → 2`**, cross-check failures **`1 → 0`** (`23/23`), `totalDebt` validated for 4/5 periods (FY2025 `₹119,883.71M`, FY2026 `₹186,132.63M`, 6M2025-09 `₹129,355.44M`, 6M2026-09 `₹191,223.18M`; FY2024 safe conflict from a truncated summary table).
  - **`Veritas Finance`:** mandatory coverage **`67.7% → 79.0% (+11.3 pp)`**, critical missing **`10 → 0`**, sections **`100.0%`**, `totalDebt` computed for **5/5 periods** (FY2024 `₹39,958.07M`, FY2025 `₹56,292.42M`, FY2026 `₹73,740.97M`, 6M2025-09 `₹61,349.65M`, 6M2026-09 `₹89,089.69M`).
- **Proceeds Table & Capital Structure (`src/engine/extract/proceeds.ts`, `src/engine/extract/rhp.ts`).** Recognises `"Proposed schedule of implementation and deployment of Net Proceeds"` and `"Proposed utilisation and deployment of Net Proceeds"`, adds 1-page lookahead when a heading sits at page bottom, scans up to `head + 14` lines for multi-tier column headers (unlocking `Sillverton` proceeds: critical missing `2 → 1`), matches `"to be funded"` / `"Amount"` columns, adds NBFC Tier I capital-base augmentation prose, widens promoter prose for `"collectively"` / `"in aggregate"` / `"constituting"` / `"on a fully diluted basis"`, and guards `promoterTableTotal` against overriding SEBI Shareholding Pattern Table `(A)` with a Promoters-only table.
- **Cross-Check Precision (`src/engine/resolve/crossChecks.ts`).** `mcap-at-cap` and `mcap-at-floor` accept exact `postIssueShares × price - empReservationShares × empDiscount` (clearing both `Swara` cross-check failures: `2 → 0`), and `promoter-pre` skips cleanly when `cap.promoterPrePct` explicitly notes `"fully diluted"`. Genuine issuer typos (such as `Sillverton`'s ad floor market cap) remain flagged as failing.
- **Section Completeness Jumps:** `sfabtech` **`82.4% → 88.2%`** (`critMiss 8 → 6`), `applcontnr` **`88.9% → 94.4%`** (`critMiss 5 → 3`, `mand 90.9% → 91.6%`), `milegears` (`critMiss 3 → 2`, `mand 85.0% → 85.3%`), `acol` (`critMiss 5 → 4`, `mand 77.1% → 77.4%`).

*(OCR research note: tested 5 Tesseract dumps across the 26-page benchmark. Single `noline2 + PSM 11` reads `1,522/1,754 (86.8%)`, naive 2-of-3 majority voting drops to `1,512/1,754 (86.2%)` and was rejected, while the 5-view oracle union reaches `1,602/1,754 (91.3%)` — `691/751 (92.0%)` on held-out `round-f` — explaining why arithmetic-oracle fusion outperforms naive voting.)*

## Round 5 upgrades: Adaptive ~300-DPI Dual-View OCR, Multi-Scale ROVER Fusion & Post-OCR Punctuation Repair

Building on Smith (2007) / Tesseract LSTM resolution guidelines (`~30–33px` cap height / `~300 DPI`), Nguyen et al. (2021, *ACM Computing Surveys* post-OCR rule-based numeric constraints), and confidence-weighted ROVER (Fiscus 1997; Reul et al. 2018):

- **Post-OCR Numeric Punctuation Repair (`src/engine/ocr/punct.ts`).** Repairs only mathematically impossible Indian/Western comma-vs-dot confusions inside OCR readings (`.,` / `,.`, multi-dot trailing 3-digit groups, comma before `.ddd`, dot-before-3 + comma-before-1–2, and impossible `,\d{3},\d{1,2}$` groupings). Leaves dates (`12.10.2026`), section numbers (`1.2.3`), and valid figures untouched. Audit across all 26 benchmark pages: **`12/12` edits valid (`0` false positives), `+6` direct hits**.
- **Adaptive ~300-DPI Dual-View Pass 2b (`src/engine/ocr/punct.ts`, `preprocess.ts`, `pdf/load.ts`, `app/platform.ts`, `cli/nodePlatform.ts`).** Root-cause analysis showed **140 of 218** remaining misses occurred on broadsheets whose pure-digit median height at `2600px` was only **`15–17px`** (`~200 DPI`). Pass 2b scales **both** render width (`3900px`) **and** `removeThinTableRules` parameters proportionally (`thinRuleOptionsForWidth`) **only** when `p50 <= 17px` (6/26 pages — **`0ms` overhead** on the other 20/26 pages, including all anchor letters), then fuses via `fuseScaledOcrReadings` (pivots on `~300 DPI` reading, keeps recovered tiny tokens, replaces with `2600px` only where `base.conf > scaled.conf + 8`).
- **26-page OCR figure benchmark (`1,754` figures, 100% local Tesseract.js):**
  - Baseline `raw PSM 4`: `1,392/1,754 (79.4%)` (held-out `round-f`: `624/751 = 83.1%`)
  - Round 3 `2600px noline2 + PSM 11`: `1,536/1,754 (87.6%)` (`round-f`: `670/751 = 89.2%`)
  - **Round 5 Adaptive ~300-DPI + ROVER + Punctuation Repair:** **`1,570/1,754 (89.5%, +10.1 pp vs baseline)`** (**held-out `round-f`: `684/751 = 91.1%`**, `6/6` tiny-type pages gained, `0/20` normal pages regressed).
- **Completeness Fixes (`src/engine/extract/rhp.ts`).** Narrows `promoterTableTotal` when a sub-heading restricts the table to Promoters alone (clearing **`milegears`** `cap.promoterPrePct` false conflict → **`validated: 91.66%`**) and marks `objects.freshIssueUse` `not-applicable` on single-object NBFC Tier I capital-base augmentations without a breakdown table (**`svatantra`**: mandatory **`80.6% → 80.9%`**, critical missing **`2 → 1`**).

## Round 6 upgrades: ROVER Sparse-vs-Line Reconciliation, Decimal-Dot Restoration & `dot<comma` Invariant

Error inspection of the remaining `181` misses after Round 5 showed that `PSM 11` (sparse text) caused two systematic errors even when the companion line-structured pass (`PSM 4`) read the figure cleanly: (a) fragmenting comma-grouped numbers (`27,72,000` → `"27" + "72,000"`), and (b) dropping faint 1–2px decimal dots (`4.31%` → `431%`, `1.47` → `147`).

- **Extended `dot < comma` Invariant (`src/engine/ocr/punct.ts`).** In Indian/Western grouping, commas only appear left of a decimal point; any dot strictly left of an internal comma (with a digit after the comma, excluding `dd.mm.yyyy` dates) is a misread comma (`2,05.80,000 → 2,05,80,000`, `1.02.90,000 → 1,02,90,000`, `1.45,44,000 → 1,45,44,000`). Audit: **`3/3` valid, `0` false edits**.
- **Zero-Cost Sparse-vs-Line ROVER Reconciliation (`reconcileSparseWithLinePass` & upgraded `fuseScaledOcrReadings`, `src/engine/ocr/punct.ts`, `src/engine/pdf/load.ts`).**
  1. **Complete un-split number over strict substring fragment** (deduplicated so a split pair emits once, and guarded against rupee-lookalike prefixes `2`/`3`/`7`/`03`/`07` so `"5,000.00"` is never overwritten by `"75,000.00"`).
  2. **Same-digits decimal-dot restoration** (`X.XX` over `XXX`, `100.0%` precision across 26 pages, `0` losses).
- **26-page OCR benchmark (`1,754` figures, 100% local Tesseract.js — zero cloud, zero extra model downloads):**
  - Baseline `raw PSM 4`: `1,392/1,754 (79.4%)` (`round-d 92.1%`, `round-e 71.7%`, held-out `round-f 83.1%`)
  - Round 3 `2600px noline2 + PSM 11`: `1,536/1,754 (87.6%)` (`round-d 95.4%`, `round-e 83.5%`, held-out `round-f 89.2%`)
  - Round 5 adaptive `~300-DPI + ROVER + punct`: `1,570/1,754 (89.5%)` (`round-f 91.1%`)
  - **Round 6 (`+ dot<comma + complete-over-fragment + dot-restore`):** **`1,591/1,754 (90.7%, +11.3 pp vs baseline)`** — `round-d` **`235/241 (97.5%)`**, `round-e` **`667/762 (87.5%)`**, **held-out `round-f` `689/751 (91.7%)`** (1 figure from Azure AI Document Intelligence's `690/751 = 91.9%`!). Even without adaptive `3900px`, **`1,567/1,754 (89.3%)`**!
- **Tested & rejected:** standalone `tessdata_best` (float32 LSTM) with `thin-rules + PSM 11` scored **`1,483/1,754 (84.5%)`** (`1,528/1,754 = 87.1%` with adaptive `3900px`, `3×` slower, `+15 MB`), and heterogeneous `fast + best` added only `+3` figures (`1,579/1,754` vs `1,576/1,754`) — not worth the bundle bloat or latency.

*(To keep evaluation honest: `round-d`/`round-e` tuned the thin-rule parameters while `round-f` remained held-out for OCR figures; the 7 prior Dec 2026 IPOs and blind `Svatantra` were added outside the repo before fixing their failures in general code. First-run scores before general fixes remain the best estimate for an unseen layout.)*

## Figures on scanned pages: three published methods (18 December 2026)

Scanned anchor letters and newspaper advertisements are where a new IPO loses most of its values on a first run. Three methods from published work on combining and correcting OCR output were tried on the first reading of the 26 hand-listed scanned pages (1,754 figures), the text every reader uses, and kept because none turned a right figure into a wrong one there (`src/engine/ocr/figureForm.ts`; [EVALUATION.md section 17](docs/EVALUATION.md)):

| Method (source) | What it does | On the 26 pages |
|---|---|---|
| Written form (noisy-channel correction, Kernighan, Church and Gale 1990; syntax checks of cheque amounts, Oliveira et al. 2002) | A figure written in a form no figure has ("2,04.15.618", "18,46.000") is put right, when a third reading of the place gives the same figure | 14 changes, all right |
| Choice by form (selection between recognisers, Lund, Walker and Ringger 2011) | Where the two readings give other digits and only one is a well-formed figure, that one is used | 7 changes, 3 right, 4 wrong in both readings |
| A third reading (ROVER, Fiscus 1997; voting over OCR outputs, Reul et al. 2018) | Where both are figures and differ, the place is cut out, enlarged twice and read as one line; it decides only when it gives one of the two exactly | 20 changes, 18 right |

The first reading gets 1,392 (79.4%) of the figures right before and **1,426 (81.3%)** after, with the second reading as it was before Rounds 5 and 6, and 1,391 (79.3%) without the rules and **1,431 (81.6%)** with them as the app runs it today, with the second reading of Rounds 5 and 6. Every changed figure carries a doubt that names the readings, so the analyst checks it before it is used, except a change of form all three readings give alike, which carries a note. On the value sets nothing that was right changed: Tonbo 102/102, the twelve earlier IPOs 857/858, round G 215/215, none wrong.

## Print forms: one typography, and a robustness bench (20 December 2026)

A new prospectus prints the same fact another way: a date as "31-Mar-26", "crore" as "cr", the rupee sign as "INR", a hyphen as an en dash, a negative figure with a true minus sign. Two things were added for this, after metamorphic testing (Chen, Cheung and Yiu 1998) and the invariance tests of CheckList (Ribeiro, Wu, Guestrin and Singh 2020); [EVALUATION.md section 18](docs/EVALUATION.md).

- **One typography when pages are read** (`plainTypography` in `src/engine/pdf/layout.ts`). A hyphen in its other code points, an en dash inside a word, the true minus sign and a dash printed against the figure it negates are written "-"; soft hyphens and zero-width characters are dropped; ligatures are written as their letters. A range, a nil in a table and the dash of a sentence stay as printed.
- **A robustness bench** (`npx tsx scripts/robustness-bench.ts`). Each of 39 rules rewrites the parsed pages of a case's offer documents into another common print form without changing the meaning; the case is built again and scored against the same hand-checked values. A value that was right as printed and is lost names a reader that depends on one print form.

On Tonbo and the twelve earlier IPOs (959 values right as printed) the four hyphen and minus rewrites lost 72 of 3,836 value checks without the typography rule, 8 of them wrong while presented as reliable (a loss per share printed with a true minus sign was read without its sign); with the rule they lose none. Over all 39 rewrites today's engine keeps 37,173 of 37,401 value checks (99.39%) on those thirteen cases and 8,346 of 8,385 (99.53%) on round G's three IPOs. The 267 losses are an open list, 12 of them wrong while presented as reliable; most come from dates as "31-Mar-26" (106), "mn" and "cr" (44) and the rupee sign as "INR" or a backtick (34). These are stress forms applied to every matching cell at once, not a first run on a new IPO.

### On IPOs not used to build it

Tonbo was used to build the engine, so its score says little about a new IPO. Fifteen more IPOs were run through it untouched, in six rounds, scored against hand-checked values (`npm run holdout`), and only then were the gaps fixed. A fix had to be general (a new layout or wording, never a value for one case), Tonbo had to stay at 102/102, and no earlier case could lose a value.

| Case | Board | Hand-checked values | First run | After fixes |
|---|---|---|---|---|
| Crystal Crop Protection | Mainboard | 79 | 37 (46.8%), 4 wrong | 79 (100%), 0 wrong |
| EAAA India Alternatives | Mainboard | 68 | 27 (39.7%), 2 wrong | 68 (100%), 0 wrong |
| Maxwell Engineering Solutions | SME | 68 | 29 (42.6%), 1 wrong | 68 (100%), 0 wrong |
| Foodlink F&B Holdings (India) | Mainboard | 71 | 62 (87.3%), 1 wrong | 71 (100%), 0 wrong |
| Mahanadi Coalfields | Mainboard | 76 | 45 (59.2%), 3 wrong | 76 (100%), 0 wrong |
| Watrana Rentals | SME | 72 | 17 (23.6%), 1 wrong | 72 (100%), 0 wrong |
| **All six** | | **434** | **217 (50.0%), 12 wrong** | **434 (100%), 0 wrong** |
| Matangi Rubber | Mainboard | 75 | 19 (25.3%), 2 wrong | 74 (98.7%), 0 wrong, 1 left to a person |
| Swara Baby Products | Mainboard | 71 | 69 (97.2%), 0 wrong | 71 (100%), 0 wrong |
| A J Packaging | SME | 77 | 41 (53.2%), 2 wrong | 77 (100%), 0 wrong |
| **Round E** | | **223** | **129 (57.8%), 4 wrong** | **222 (99.6%), 0 wrong** |
| **All nine** | | **657** | **346 (52.7%), 16 wrong** | **656 (99.8%), 0 wrong** |
| Social Worth Technologies (FIBE) | Mainboard | 66 | 59 (89.4%), 1 wrong | 66 (100%), 0 wrong |
| Lalbaba Engineering | Mainboard | 70 | 47 (67.1%), 0 wrong | 70 (100%), 0 wrong |
| Atomberg Technologies | Mainboard | 65 | 60 (92.3%), 0 wrong | 65 (100%), 0 wrong |
| **Round F** | | **201** | **166 (82.6%), 1 wrong** | **201 (100%), 0 wrong** |
| **All twelve** | | **858** | **512 (59.7%), 17 wrong** | **857 (99.9%), 0 wrong** |
| Veritas Finance | Mainboard | 65 | 62 (95.4%), 0 wrong | 65 (100%), 0 wrong |
| Aditya Creative Ornaments | SME | 75 | 43 (57.3%), 0 wrong | 75 (100%), 0 wrong |
| Mehta Hitech Industries | Mainboard | 75 | 63 (84.0%), 0 wrong | 75 (100%), 0 wrong |
| **Round G** (keys not yet checked by a second person) | | **215** | **168 (78.1%), 0 wrong** | **215 (100%), 0 wrong** |
| **All fifteen** | | **1,073** | **680 (63.4%), 17 wrong** | **1,072 (99.9%), 0 wrong** |

The first-run column is the honest measure of how VeriIPO does on an IPO it has not seen: most gaps showed up as missing values (reported as exceptions), and a few as wrong values. Maxwell was run after the fixes for Crystal and EAAA, and still scored 42.6% on its first run, because an SME prospectus is laid out differently. The last three (round D, 8 December 2026) were run after all the earlier fixes: 124 of 219 values (56.6%) on the first run, then 217 of 219 (99.1%) after general fixes, none wrong. The three values still missing are anchor investor counts on scanned allocation letters whose tables do not read completely; the engine reports them rather than guess. After their fixes, all six are development data like Tonbo. Round E then tested three more IPOs once, after all those fixes, and kept that first run before fixing anything: 129 of 223 (57.8%), with 4 values wrong while presented as reliable, close to round D's 56.6%. The spread between issuers is wide. Swara Baby Products scored 97.2%. Matangi Rubber scored 25.3%, because its prospectus prints page numbers as "Page | 92", which the engine did not know, so it found no section to read in it. The other faults were a scanned advertisement whose junk text layer kept it from OCR, Hindi OCR that drops the digit after the rupee sign (two P/E values read as 5.73 and 6.60 instead of 15.73 and 16.60), an offer size taken from the wrong row of an advertisement table, and new wordings in two anchor letters. After general fixes for these faults the three score 223 of 223, none wrong, with Tonbo still at 102/102 and the six earlier IPOs at 431 of 434 ([section 8 of the evaluation](docs/EVALUATION.md#8-ipos-not-used-to-build-the-engine)); round E is now development data too. Across all nine IPOs not used to build the engine, the first runs found 346 of 657 values (52.7%), 16 wrong. The first-run reports are kept unchanged in [docs/holdout](docs/holdout).

Round F (13 December 2026) was the first round run on an engine frozen beforehand, to test four changes taken from published research: a second OCR reading of rupee amounts, chapters found from the headings on the pages, page search merged from three searches, and optional cloud OCR. Three Mainboard IPOs that opened that day were picked after the freeze, and their 201 values were written from the pages before any run. The engine before those changes, the frozen engine and the frozen engine with cloud OCR all found the same 166 values (82.6%), with 1 wrong while presented as reliable. So a first run on new IPOs rose from about 57% to 82.6% because of the general fixes of the earlier rounds, not because of the research-based changes. What those changes did raise: the figures read on ten new scanned pages (79.5% to 83.2% of 751 hand-listed figures in the app, 91.9% with cloud OCR) and how often the page that states a value is among the pages sent to the language model (88.4% to 95.5%). After general fixes the three score 200 of 201, none wrong; the value still missing is an investor count on a scanned table, which cloud OCR reads (201 of 201) ([sections 8 and 12 of the evaluation](docs/EVALUATION.md#12-methods-taken-from-published-research)). Across all twelve IPOs the first runs found 512 of 858 values (59.7%), 17 wrong.

Round G (17 and 18 December 2026) rehearsed the live test: three IPOs nobody had worked on, run once from NSE's own archive files in one step (`npm run new-case`) on an engine frozen beforehand, after their answer keys were written from the pages. Every one of the 31 files was typed right from its name or first page, and each IPO took 3 to 8 minutes, almost all of it OCR. The first run found 168 of 215 values (78.1%) and presented none wrongly; each miss was a reported gap. After general fixes (a statement dated "30-09-26", new wordings in anchor letters and advertisements, labels printed around their figures) the three score 212 of 215, and 215 of 215 with the Round 3 OCR work merged on 18 December (two OCR readings of a scanned table fused and checked by arithmetic) ([rehearsal](docs/rehearsal.md), [section 8 of the evaluation](docs/EVALUATION.md#8-ipos-not-used-to-build-the-engine)). Round G's answer keys were written by one reader each and are kept outside the repository until a second person checks them.

Round D also changed how scanned pages are read. Tesseract now reads them as one column of text of variable sizes instead of one uniform block (its default). On six scanned pages from four IPOs, with all 241 figures written down by hand from the page images, the share of figures read exactly went from 75.9% to 92.1%. Those pages were also used to choose the setting, so it was tested again on ten new scanned pages of the round E IPOs, with all 762 figures written down before any run: 68.2%, against 55.9% with the old setting. Advertisements scanned at low resolution read worst (55.2%; 87.4% on the other seven pages). What the engine itself read on round E's first run was 46.9%, because of the junk text layer and the Hindi OCR above; after the fixes it reads 68.2%, the same as raw OCR ([section 11 of the evaluation](docs/EVALUATION.md#11-ocr-reading-accuracy)).

Tables have no gold value, so the 20 tables of the four cases (selling shareholders, use of proceeds, listed peers, anchor allocations, risk factors) were also compared row by row with their pages. On the first reading 8 were right and 4 were wrong. After general fixes 18 are right, none is wrong, one anchor table read from a scan is marked for a person to confirm three names, and one scanned anchor table is still not read ([first reading](docs/holdout/round-c-tables-first-run.md), [after fixes](docs/holdout/round-c-tables-after-fixes.md)).

The hand-checked values cover only some fields, so a last pass looked up, in the documents, the values the four cases had left empty. Where a document prints one, the reader was fixed in general code: the accounting ratios table, the capitalisation statement, statement lines printed under a caption that has no figure of its own, a balance sheet section closed by a bare "Total", and wording such as "investment activities" or "Exceptional Item". That filled 69 more values (Tonbo 3, Crystal 8, EAAA 13, Maxwell 45), each checked by hand against its page, and 16 cross-checks that had no inputs now run and pass. The scores above did not change, because none of these fields had a hand-checked value. Details in [section 10 of the evaluation](docs/EVALUATION.md#10-values-printed-but-not-read).

## The four rules

These come from the idea pitch, and the code keeps them:

1. **No source, no fact.** Every value carries its file, page, the line it was read from and a confidence score. A value that cannot be found is marked missing and listed as an exception. It is never guessed. The tests check that each value's quoted text is on the cited page.
2. **AI does not do the maths.** Every ratio and limit is computed by fixed formulas in code, on exact values, with guards (division by zero, a negative base, periods of different length). The same inputs always give the same result. The IPO Working repeats each calculation as a live Excel formula and checks it against the engine.
3. **Never pick a value silently.** Sources are ranked (RHP, then exchange and company filings, then the anchor filing, then internal files, then approved market snapshots). When sources disagree, both values are shown and nothing is applied until a person selects one and writes a reason. Calculations and policy checks that need the value wait. A low-confidence OCR reading that disagrees with a stronger source is set aside as a misread, with the reason shown.
4. **People make every decision.** The policy result is labelled indicative. The recommendation box is written by the analyst. A reviewer approves each section, and the approver signs off the note (maker-checker). A reviewer cannot approve a section that uses a value they set, and a critical exception, such as a policy breach, can be accepted only by a reviewer, never by the analyst who prepares the case. Any later change to a value a section uses, including a value it was looked up by (the industry behind an exposure figure), puts that section back to draft.

## What it does

| Step | In VeriIPO |
|---|---|
| 1. Read every document | Each file is registered with an ID, SHA-256 checksum, version, owner, confidentiality level and hierarchy rank. Text and tables are read page by page; scanned pages (the policy extract, newspaper ads) go through OCR. Hindi and other regional editions are read with English OCR (the papers in these cases print the advertisement itself in English), Kannada editions with Kannada and English. Each page is read a second time in another layout mode, and a value from a figure the two readings give differently is shown with both, for a person to check on the page image (in the browser this second reading is a choice on New case). Market data is taken from snapshots with the time retrieved and the "data as of" time; a snapshot is used only after a reviewer approves it. |
| 2. Find facts with proof | 350 fields (issuer, rating, issue, capital, financials for three years and the stub period, KPIs, valuation, anchor book, risks, policy thresholds, exposure). Each value keeps its unit, period, source page, highlighted line and confidence. |
| 3. Catch conflicts and gaps | Values from different sources are compared at the precision each source prints. Readings published after the appraisal date, or from unapproved snapshots, are set aside, and the reason is kept. Exception types: missing field, conflict, stale or post-dated data, unsupported calculation, low confidence, OCR reading set aside, source not approved, policy breach, policy uncertain. |
| 4. Calculate and check the policy | 141 calculations (growth, margins, returns, leverage, working capital, valuation against peers, anchor book, the bank's proposed investment and limits). Each one shows its formula, inputs, period and sources. Issuer-reported KPIs are recalculated and compared. 24 policy rules: the 7 from the pitch, plus issuer, annual, direct and aggregate capital market exposure (CME), IPO book and data-age limits, plus further limits a policy may state. Each rule reads its threshold and clause from the ingested policy and gives pass, fail, conditional or manual review. A mandatory check in manual review withholds the overall conclusion. |
| Red flags | 17 fixed checks for what most often stops a committee: criminal cases and SEBI action (from the litigation table), notices and penalties of regulators, claims against the issuer's materiality threshold, pledged promoter shares, negative cash from operations, losses, profit that does not turn into cash, receivables, debt, contingent liabilities, remarks of the auditor, loan defaults, delays in dues, few customers, offer for sale and price against peers. Each names its rule, what was found and the page. A check ends as raised, clear or not checked: where the document is silent it is "not checked", never "clear". The levels are VeriIPO's own, not the policy's. No model is used. |
| The IPO in brief | The whole IPO in about seven plain sentences, each with its pages: who the company is, the offer, what the money is for, the latest year, the price against peers, the promoters' holding and the red flags. It opens the Overview and the IC note, and gives no view on whether to invest. |
| 5. Write the IPO Working and IC note | The IPO Working (xlsx) has these sheets: Cover, Parameters, Inputs, Financials, Calculations (live formulas), Policy, Exceptions, Sources, Tables and Audit. Change a parameter, such as the amount or the bid price, and Excel recalculates. The IC note (docx and pdf) follows the Mainboard or SME template. Every line is labelled as an extracted fact, a system calculation, drafted narrative, an analyst input or a policy check, and carries its source key and page. The exception report is a CSV. The audit export is JSON with a hash chain. |
| 6. Review, approve and audit | Demo users for five roles: analyst (maker), reviewer (checker), IC approver, internal audit (read only) and business viewer (masked). Actions include correcting a value, selecting between sources, entering a missing value with its source, accepting or reopening an exception, approving a snapshot, and editing narrative. Sections are approved and the note is submitted, approved or returned. Every action is an event with a reason. The case is recomputed from the events, so any earlier version can be viewed read-only, and any two versions compared on the Audit screen: the values and calculations that differ, with who changed them and why (or the case-wide actions, such as an approved snapshot or a changed parameter, when no action names the value), the note sections whose approval differs, and the policy outcome in each. The comparison can be written into the audit export, masked for the reader's role like the rest of it. Each event stores the hash of the event before it and its own hash when it is recorded; the audit trail and the audit export check those stored hashes, so an event changed or removed later is reported with its number. A case whose log fails that check shows a warning on every screen, takes no further review actions and exports only its audit files. When the published reference case is rebuilt, actions a browser recorded on the old copy no longer fit its log: they are set aside with a note (not reported as an edit) until someone clears them. The viewer sees confidential policy and restricted exposure data as masked, on screen and in the exports. Text a person writes (narrative, recommendation, a reason in the audit trail) is masked at the level of what it is about. |

## Language model features (optional)

The pitch promised an AI layer: a language model with page search, whose answers are checked against the page. It is built, and it is off until an analyst connects a model. Everything above (extraction, calculations, policy checks, the evaluation results) works without it and does not depend on it.

| Feature | Where | What the model does | What VeriIPO checks before anyone can use it |
|---|---|---|---|
| Ask the documents | its own screen | Answers a question from the public pages, citing passages | Every quoted passage is on the page it cites (outlined in the page viewer), and every figure in the answer appears in a quoted passage. Answers are for reading; nothing in the case changes. |
| Find with AI | a missing field | Looks for the value on the public pages and quotes where it is printed | The passage is on the cited page, the value is in the passage, an amount's scale (₹ million, ₹ crore) is printed on that page, a date is printed in the passage. Only then is "Review and record" offered. |
| Copy an anchor table | *Fill gaps with AI*, when the number of anchor investors is still missing and the anchor letter is scanned | Copies the allocation table row by row from the page images of the letter (one request a page); it does no sum | Every row agrees by arithmetic (shares x the allocation price = the amount, or shares / the shares allocated = the percentage), the rows add up exactly to the shares allocated, and the serial numbers run 1, 2, 3 with no gap. The count is the number of rows, counted by the code, and is then offered for a person to accept. |
| Draft with AI | the note editor | Writes a section's narrative from that section's facts and calculations | Every figure in the draft must be one of the section's figures. Save stays off until they all match. |

- **Model and connection.** Claude, through the official Anthropic TypeScript SDK, called from the browser. On the two VeriIPO sites on Azure no key is needed: they use the sites' own connection, a small relay (`infra/appservice/claudeRelay.mjs`) on a second App Service, in India (aureka-veriipo-ai.azurewebsites.net, which holds only the relay; Anthropic's API does not serve Azure's East Asia region, where the site's App Service runs) that holds an API key on the server, in an Anthropic workspace with a monthly spend limit. It passes on only the app's own requests (its own system prompts, each with its own limits on size and output, one streamed message, the one model, effort up to high), limits use per computer (requests, and US$5 an hour) and per day (US$8; a request holds what it may cost while it runs, its input as estimated and then as counted, and all the output it asks for, and is then counted at what its answer used; a request that would pass a limit only with what requests in progress hold is sent again when one of them ends; the day's total is kept across restarts), keeps nothing and never returns the key. The app keeps each request within its task's limits: a question or a gap with more pages than fit sends its best-ranked pages. A key typed in the AI settings is used instead, sent straight to the API address, and allows any effort. The default model is Claude Opus 5.5 (`claude-opus-5-5`) at effort high; the effort can be changed in the AI settings. The model name and the API address can be changed, so a gateway inside the bank can be used instead of Anthropic's API. The key stays in the browser tab (or on the computer, if the analyst ticks "remember") and is sent only to that address. Answers stream as they are written and show the tokens used. On Anthropic's own API, server-side fallback is on: if the model declines a request, a fallback model may answer, and the answer says so.
- **What is sent.** Only pages of PUBLIC documents (prospectus, exchange notices, anchor filing, advertisements): the 10 pages that best match a question, or 6 for a field, found by BM25 page search over words and word pairs. Page images are sent for a page the engine read by OCR: one page for the second reading of a value cited on it, and the scanned pages of a public anchor letter whose table could not be read. The prospectus would fill every place, so a few places go to the other kinds of document. For drafting, only the facts and calculations of a section whose content is all public. The Investment Policy, the exposure summary, the bank's proposed amount and anything an analyst typed are never sent, and the summary, policy, exceptions and recommendation sections are never drafted.
- **Live check.** `npm run eval:ai` runs the three features against a real model with your own API key and scores them against the hand-checked values (`--dry-run` shows the plan and cost first; `--out` saves the report and `--replies` the replies as received). It was run on 7 December 2026 with Claude Opus 5.5: 10 of 10 missing values found and checked, 2 of 2 drafts with every figure from their facts, and 6 of 6 answers checked and complete ([report](docs/live-model-check.md)). On 8 December the same 18 requests at effort max (the model thinking as much as it chooses to) also scored 18 of 18, the same as at medium, at about 2.7 times the cost (US$3.54 against US$1.31) ([report](docs/live-model-check-max.md)). The app used effort medium until 15 December 2026; the sites now default to high, the owner's choice. The same kinds of request on the three new IPOs of round E, at effort max, passed 45 of 53 (Ask 17 of 19, Find 23 of 29, Draft 5 of 5), and no wrong value got through the checks: 6 of the misses were right answers the checks could not trace to a cited passage (a figure misread by OCR, a citation missing or on the wrong line), and in 2 the page search had not sent the page with the value ([reports](docs/live-model-check-new-ipos)). After round E's fixes the saved replies, scored again, pass 48 of 53, and the five that still failed were sent again: four passed, and the fifth had the right value but cited no passage, so the check refused it ([reports](docs/live-model-check-new-ipos-after-fixes)). The first run on the reference case found a defect that is now fixed: when the model copied a passage with a range onto the value line, the reader took the first figure (665 for the upper end of the price band, which is 700) and the check passed it. Details in [section 7 of the evaluation](docs/EVALUATION.md#7-the-optional-language-model-features).
- **People still decide.** A found value is never filled in by itself. The analyst opens it in the value editor, prefilled with the source page and the quoted passage, and records it as analyst input with a reason. A saved draft is labelled *Drafted narrative* with the model's name and the name of the person who saved it. Both go into the audit trail like any other action.

## Try the demo

Use a PC browser: VeriIPO is laid out for a screen at least 1280 pixels wide, with the review steps numbered in the side menu in the order the work is done.

1. Open the live demo and choose **Tonbo Imaging India Limited (reference case)**.
2. **Overview:** the IPO in brief, its red flags, coverage, traceability, the indicative policy outcome (R6, the industry limit, is breached by the proposed ₹20 crore), and the open items.
3. **Extracted fields:** open any value to see its page. The viewer highlights the line. The buttons above the table show what needs a look (conflicts, missing and low-confidence values). Try *Offer size at floor price*: the Hindi ad's OCR read ₹8,084.83 million where the ad prints ₹8,094.83 million, and that reading is set aside as a misread.
4. **Calculations**, **Red flags** and **Policy checks:** formulas, inputs, the flags with the page of each, clause text and the limit bars.
5. Open *Change parameters*, pick the prepared scenario **Post-listing review (4 Dec 2026)** and record the change. The approved market snapshots now apply. Two real conflicts between public sources appear (anchor mutual fund share, overall subscription), and the conclusion is withheld until they are resolved.
6. Switch user at the top right. As the analyst, confirm the business group (a low-confidence value) with a reason, write the recommendation and submit the note. As the reviewer, accept the open critical policy breach with a rationale (the analyst cannot) and approve the sections. After step 5 that breach is R13, the age of the exposure data; in the pre-bid scenario it is R6, the industry limit. As the approver, approve the note. Then change the proposed amount as the analyst and watch the note and its sections go back to draft.
7. **IC note** and **Audit trail:** export the xlsx, docx, pdf, exception report and audit files. The audit trail checks each event against the hash stored when it was recorded, and "View case" shows any earlier version. *Compare versions* puts two versions side by side (after step 6, compare the version before the parameter change with the latest), and its export button writes the comparison into the audit export. Switch to the business viewer to see the masked note and audit trail.
8. **Ask the documents** (on the two VeriIPO sites on Azure no key is needed; elsewhere press *Set up* and add your own Anthropic API key, or a gateway address): try *What are the price band, the lot size and the employee discount?* Open a quoted passage to see it outlined on the page. On **Extracted fields**, open a missing field and press *Find with AI*. In the **IC note**, *Edit narrative* on a section offers *Draft with AI*.
9. **New case:** drag your own files onto the page, a folder of them, or the zip files as NSE publishes them (or use *Choose files* / *Choose a folder*), or press "Use the reference case files", and the whole pipeline (with OCR) runs in the browser. Each file's type and class are guessed from its name and first page; a scanned first page is read by OCR as soon as the file is added, so the table shows them before anything is ingested. *Add the sample policy and exposure files* adds the synthetic bank files when the bank's own are not at hand. A checklist beside the drop area shows which kinds of document have been added. All 14 files of the reference case take about 5 to 8 minutes, most of it OCR, and longer with *Read scanned pages twice* ticked. The steps for an IPO handed over at the finale, with times and what to do when something fails, are in [docs/LIVE_TEST_RUNBOOK.md](docs/LIVE_TEST_RUNBOOK.md).

## Data used

- **Public documents (real):** the Red Herring Prospectus and abridged prospectus, the NSE pre- and post-anchor issue information, the anchor allocation letter, and the price band advertisements in Financial Express (English), Jansatta (Hindi) and Vishwavani (Kannada).
- **Market snapshots (public, saved with timestamps):** NSE issue information and quote, Chittorgarh.com and InvestorGain pages. These are marked unofficial where they are.
- **Fifteen more IPOs (real, public, from NSE):** the RHP, abridged prospectus, anchor allocation letter, pre- and post-anchor issue parameters and price band advertisements of Crystal Crop Protection, EAAA India Alternatives, Maxwell Engineering Solutions (an SME issue), Foodlink F&B Holdings (India), Mahanadi Coalfields, Watrana Rentals (an SME issue), for round E, Matangi Rubber, Swara Baby Products and A J Packaging (an SME issue), for round F, Social Worth Technologies (FIBE), Lalbaba Engineering and Atomberg Technologies, with their hand-checked values in `data/gold/`, and, for round G, Veritas Finance, Aditya Creative Ornaments (an SME issue) and Mehta Hitech Industries, whose answer keys are drafts kept outside the repository until a second person checks them. They reuse the synthetic policy and exposure files below.
- **Synthetic (made for this demo):** the Investment Policy v4.2 extract and the CME and IPO exposure summary as on 30 Sep 2026. They are built by `npm run synthetic` (scripts/make-synthetic-inputs.ts) and labelled SYNTHETIC on every page. They are not the bank's documents and contain no real limits or exposure.

## Run it locally

Node.js 20.19 or later (22 or 24 recommended).

```bash
npm install
npm run dev          # web app on http://localhost:5173
npm test             # 1213 tests: units, the full reference case, the OCR and plausibility checks, the leak check and the language model layer (the first run parses and OCRs the reference case, about 5 minutes; later runs take seconds)
npm run eval         # evaluation report against the targets; add -- --cold to time a full parse with OCR
npm run holdout -- --case crystal --case eaaa --case maxwell --case foodlink --case mahacoal --case watrana   # score the six other IPOs against their hand-checked values
npm run holdout -- --case matangi --case swara --case ajpack   # round E: three IPOs run once as new data, then fixed
npm run holdout -- --case fibe,lalbaba,atomberg   # round F: three IPOs run once on a frozen engine, then fixed
node scripts/accuracy-gate.mjs   # type check, tests, evaluation and all twelve held-out IPOs against the floor in docs/accuracy-baseline.json (--quick skips the tests)
npm run eval:ai -- --dry-run   # live check of the language model features (needs your own API key; without --dry-run it sends requests)
npm run eval:ai -- --case swara --effort max --dry-run   # the same check on one of round E's IPOs; --resume <replies file> finishes a run that was cut off, --item <task:item> sends only the requests named
npm run case -- --out out   # command line: run both scenarios and write all outputs to out/
npm run new-case -- --folder <dir> --date 2026-12-08 --amount 20 --out out/new --ai-plan   # a new IPO in one step from a folder of its files or zip files: types from names and first pages, outputs, the time of each step and the plan of Fill gaps with AI
npm run build        # production build in dist/
```

After changing extraction, run `npm run prepare-case` to rebuild the reference case the web app loads (public/cases/tonbo/case.json).

## How it is built

TypeScript throughout. The same engine runs in the browser (React app) and in Node (command line and tests).

```
src/engine/
  ingest/      document register (checksum, version, owner, class), PDF/xlsx/JSON parsing, OCR fallback
  pdf/         text layout, table detection, section index (contents list and page headings)
  ocr/         OCR settings (`PSM 4`/`11`/`6`), pure-TS thin table-rule removal (`preprocess.ts`), rupee-sign second reading, dual-reading comparison (`agree.ts`), optional cloud OCR client
  extract/     field extraction per document type (RHP, exchange filings, anchor letter, ads, policy, exposure, snapshots)
  catalog/     field catalogue (350 fields, critical / non-critical / optional), periods, source hierarchy
  resolve/     reconciliation (precision-aware agreement, set-aside rules, conflicts), exposure linking, cross-checks
  calc/        141 deterministic calculations with guards
  policy/      rule set (configuration) evaluated against thresholds read from the policy text
  exceptions/  exception report
  redflags/    the Red Flag Detector: fixed checks on the values and sentences read
  narrative/   narrative drafted only from resolved, cited facts, and the IPO in brief
  note/        IC note builder from the Mainboard / SME templates, section approval state
  review/      event log, replay, roles, maker-checker, approval staleness
  security/    confidentiality levels, role clearance, masking
  output/      IPO Working (exceljs), IC note (docx, pdfmake), exception report, audit export with hash chain
  ai/          optional language model layer: public page file, BM25 page search, Claude calls through the
               Anthropic SDK, checks on quotes, figures, scales and dates
src/app/       React workspace: case list, new case, the 11 case screens, page viewer with highlights, pure-React markdown renderer (`ai/markdown.ts`, `RichText.tsx`)
src/cli/       Node runner, a new case from a folder in one step, evaluation, holdout scoring, live model check, case builder
api/           small function for the optional cloud OCR on the Azure copy: it passes a scanned page of a PUBLIC
               document to Azure AI Document Intelligence and returns the words with their boxes
infra/         Azure settings: the Static Web App's headers and file types, and the small server that
               serves the same build with the same headers on App Service (aureka-veriipo.azurewebsites.net),
               with the sites' connection to Claude (claudeRelay.mjs), which holds the API key on the server
tests/         unit tests, end-to-end tests on the reference case (gold sets in data/gold/), and the
               language model tests, which run the real SDK against a local stand-in for the Messages API
```

Changes from the idea pitch:

- **Stack.** The pitch planned Python, FastAPI, Streamlit and PostgreSQL. The prototype instead runs as a static web app. Files are parsed and stored in the browser (IndexedDB), so documents never leave the user's machine (the one exception is the optional cloud OCR on the Azure copy, for the scanned pages of public documents, and only when it is ticked). That keeps the "data stays inside" promise without a server, and the same code runs on a bank server through the Node runner. PDF.js replaces PyMuPDF and pdfplumber, Tesseract.js replaces Tesseract, exceljs replaces openpyxl, and docx with pdfmake replaces python-docx.
- **Where AI is used.** Facts are read by layout-aware patterns, table parsing and OCR, then verified against the page. This is deterministic, so every number is reproducible and testable (rule 2), and the results above do not depend on a model. The language model with page search from the pitch is an optional layer on top (see *Language model features*). It answers questions, looks for missing values and drafts narrative, and each of its outputs passes the same kind of check before a person can use it.

## Limits and next steps

- Hindi editions are read with English OCR data, because Hindi dailies print the advertisement in English as a rule and Hindi data lost the digit after the rupee sign (section 11 of the evaluation). Text in Devanagari is not read; an advertisement printed in Hindi would not be.
- OCR data is bundled for English, Hindi and Kannada only. An advertisement printed in another regional script (Marathi, Gujarati, Tamil and so on) would not be read; the regional editions in these cases print it in English, so they are read.
- The abridged prospectus is registered but gives no values; its figures repeat the RHP.
- The red flag checks read what the offer document says, in the wordings seen so far; a matter told in other words is missed and shows as not checked. The sentence reader was right on 65 labelled sentences (`tests/redFlagBench`; 21 of the 22 kept apart were right on the first run) and the two litigation checks gave 37 of 42 right on 21 real tables read by eye, with 5 left as not checked because the headings run together, and none wrong. On documents it has not seen it will do less well.
- Users and roles are demo users without sign-in. A bank deployment would use the bank's identity provider and a server-side event store.
- The language model features were tested against a local stand-in for the API (in the tests and in the browser), in live runs of the same 18 requests on the reference case, at effort medium and at effort max, which all passed after the fix the first run led to, and in 53 requests on round E's three IPOs at effort max, of which 45 passed and none let a wrong value through; scored again with the checks as changed by round E's fixes, 48 of those replies pass, and of the five that still failed, sent again, four pass (the fifth had the right value but no citation). That is a small sample, and a model can cite differently from one run to the next. The checks catch a wrong quote, figure, scale or date; they cannot judge whether an answer is complete or a sentence is fair. They also refuse some right answers: the keyword page search can miss the page that has the value, and the check takes figures as the page text prints them, so an OCR misread on a scanned page makes a right answer unverifiable.
- Thirteen IPOs is still a small sample. On the twelve not used to build the engine, first runs found between 23.6% and 97.2% of the hand-checked values (56.6%, 57.8% and 82.6% for the last three rounds, each run after all the earlier fixes). The gaps of all twelve were fixed in general code after their first runs, and the next IPO will have layouts of its own. Gaps show up mostly as missing values with an exception, not as wrong values (17 of 858 were wrong on the first runs). The hand-checked values were written from the pages by one reader and have not been checked by a second.
- Cloud OCR is offered only on the Azure copy and uses a free tier of 500 pages a month. It read 91.9% of the figures on ten new scanned pages against 83.2% in the app, and it changed no value on a first run.
- The audit trail in this browser demo is kept in the browser's storage. The stored hashes show an edited or removed event, but someone who rewrites the whole store could recompute them; a deployment keeps the log and its latest hash on a server.
- Page search is keyword based (BM25). A question in words the documents do not use can miss the right page.
- Next: a full live run of round E's language model requests with the changed page search (only the five that failed were sent again; section 7 of the evaluation), more Mainboard and SME cases scored on their first run, BSE snapshots, harder questions for the live model check, and a bank-hosted model gateway.
