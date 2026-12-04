# VeriIPO

AI assistant for IPO Workings and Investment Committee (IC) notes, with a source page for every fact.

AUreka Hackathon by AU Small Finance Bank, problem statement UC2: *AI-Powered IPO Note and Investment Working Automation*. Reference case: the Tonbo Imaging India Limited IPO.

Team: Sachin Chauhan, Nishaad Gangal.

**Live demo:** https://veriipo.netlify.app (runs in the browser; nothing is uploaded to a server)

VeriIPO prepares the slow parts of an IPO appraisal for the DCM desk. It reads the offer documents, exchange filings, newspaper advertisements, the Investment Policy and the exposure summary. From them it drafts the IPO Working (Excel) and the IC note (Word and PDF), with an exception report and an audit trail. It supports the decision but never makes or carries out an investment decision: people review, correct and approve every draft.

## Results on the reference case

From `npm run eval -- --cold` (full report: [docs/evaluation-results.md](docs/evaluation-results.md), method: [docs/EVALUATION.md](docs/EVALUATION.md)).

| Target from the problem statement | Required | Result |
|---|---|---|
| Fields extracted correctly (hand-checked gold set of 102 values) | 95% or more | 100% (102/102) |
| Calculations correct (24 re-derived by hand, 43 issuer-reported figures recalculated) | 100% | 100% |
| Values linked to a source page | 100% | 100% (320 values) |
| Policy checks giving the expected result (13 rules, 2 scenarios) | all | 26/26 |
| IC note sections filled | 90% or more | 93.8% (15 of 16) |
| Time saved on the first draft (estimate, assumptions in the report) | 60% or more | about 88% |

The case has 14 documents and 607 pages; 21 scanned pages are read by OCR. A full run with OCR takes about 4 to 5 minutes on a laptop. Recomputing the case after a review action takes well under a second.

## The four rules

These come from the idea pitch, and the code keeps them:

1. **No source, no fact.** Every value carries its file, page, the line it was read from and a confidence score. A value that cannot be found is marked missing and listed as an exception. It is never guessed. The tests check that each value's quoted text is on the cited page.
2. **AI does not do the maths.** Every ratio and limit is computed by fixed formulas in code, on exact values, with guards (division by zero, a negative base, periods of different length). The same inputs always give the same result. The IPO Working repeats each calculation as a live Excel formula and checks it against the engine.
3. **Never pick a value silently.** Sources are ranked (RHP, then exchange and company filings, then the anchor filing, then internal files, then approved market snapshots). When sources disagree, both values are shown and nothing is applied until a person selects one and writes a reason. Calculations and policy checks that need the value wait. A low-confidence OCR reading that disagrees with a stronger source is set aside as a misread, with the reason shown.
4. **People make every decision.** The policy result is labelled indicative. The recommendation box is written by the analyst. A reviewer approves each section, and the approver signs off the note (maker-checker). Any later change to a value a section uses puts that section back to draft.

## What it does

| Step | In VeriIPO |
|---|---|
| 1. Read every document | Each file is registered with an ID, SHA-256 checksum, version, owner, confidentiality level and hierarchy rank. Text and tables are read page by page; scanned pages (the policy extract, newspaper ads) go through OCR. Hindi pages use Hindi OCR. Market data is taken from snapshots with the time retrieved and the "data as of" time; a snapshot is used only after a reviewer approves it. |
| 2. Find facts with proof | 350 fields (issuer, rating, issue, capital, financials for three years and the stub period, KPIs, valuation, anchor book, risks, policy thresholds, exposure). Each value keeps its unit, period, source page, highlighted line and confidence. |
| 3. Catch conflicts and gaps | Values from different sources are compared at the precision each source prints. Readings published after the appraisal date, or from unapproved snapshots, are set aside, and the reason is kept. Exception types: missing field, conflict, stale or post-dated data, unsupported calculation, low confidence, OCR reading set aside, source not approved, policy breach, policy uncertain. |
| 4. Calculate and check the policy | 141 calculations (growth, margins, returns, leverage, working capital, valuation against peers, anchor book, the bank's proposed investment and limits). Each one shows its formula, inputs, period and sources. Issuer-reported KPIs are recalculated and compared. 13 policy rules: the 7 from the pitch plus issuer, annual, direct and aggregate capital market exposure (CME), IPO book and data-age limits. Each rule reads its threshold and clause from the ingested policy and gives pass, fail, conditional or manual review. A mandatory check in manual review withholds the overall conclusion. |
| 5. Write the IPO Working and IC note | The IPO Working (xlsx) has these sheets: Cover, Parameters, Inputs, Financials, Calculations (live formulas), Policy, Exceptions, Sources, Tables and Audit. Change a parameter, such as the amount or the bid price, and Excel recalculates. The IC note (docx and pdf) follows the Mainboard or SME template. Every line is labelled as an extracted fact, a system calculation, drafted narrative, an analyst input or a policy check, and carries its source key and page. The exception report is a CSV. The audit export is JSON with a hash chain. |
| 6. Review, approve and audit | Demo users for five roles: analyst (maker), reviewer (checker), IC approver, internal audit (read only) and business viewer (masked). Actions include correcting a value, selecting between sources, entering a missing value with its source, accepting or reopening an exception, approving a snapshot, and editing narrative. Sections are approved and the note is submitted, approved or returned. Every action is an event with a reason. The case is recomputed from the events, so any earlier version can be viewed read-only. The event log is hash-chained, so a change or a removed event is detected. The viewer sees confidential policy and restricted exposure data as masked, on screen and in the exports. |

## Try the demo

1. Open the live demo and choose **Tonbo Imaging India Limited (reference case)**.
2. **Overview:** coverage, traceability, the indicative policy outcome (R6, the industry limit, is breached by the proposed ₹20 crore), and the open items.
3. **Extracted fields:** open any value to see its page. The viewer highlights the line. Try *Peer group P/E - average*: the Hindi ad's OCR read 84.62 where the ad prints 81.62, and that reading is set aside as a misread.
4. **Calculations** and **Policy checks:** formulas, inputs, clause text and the limit bars.
5. Open *Change parameters*, pick the prepared scenario **Post-listing review (4 Dec 2026)** and record the change. The approved market snapshots now apply. Two real conflicts between public sources appear (anchor mutual fund share, overall subscription), and the conclusion is withheld until they are resolved.
6. Switch user at the top right. As the analyst, resolve a conflict with a reason and write the recommendation. As the reviewer, approve the sections. As the approver, approve the note. Then change a value as the analyst and watch the affected sections go back to draft.
7. **IC note** and **Audit trail:** export the xlsx, docx, pdf, exception report and audit files. The audit trail verifies the hash chain, and "View case" shows any earlier version.
8. **New case:** upload your own files, or press "Use the reference case files", and the whole pipeline (with OCR) runs in the browser. All 14 files take about 5 to 8 minutes, most of it OCR.

## Data used

- **Public documents (real):** the Red Herring Prospectus and abridged prospectus, the NSE pre- and post-anchor issue information, the anchor allocation letter, and the price band advertisements in Financial Express (English), Jansatta (Hindi) and Vishwavani (Kannada).
- **Market snapshots (public, saved with timestamps):** NSE issue information and quote, Chittorgarh.com and InvestorGain pages. These are marked unofficial where they are.
- **Synthetic (made for this demo):** the Investment Policy v4.2 extract and the CME and IPO exposure summary as on 30 Sep 2026. They are built by `npm run synthetic` (scripts/make-synthetic-inputs.ts) and labelled SYNTHETIC on every page. They are not the bank's documents and contain no real limits or exposure.

## Run it locally

Node.js 20.19 or later (22 or 24 recommended).

```bash
npm install
npm run dev          # web app on http://localhost:5173
npm test             # 47 tests: units plus the full reference case (first run parses and OCRs, about 5 minutes)
npm run eval         # evaluation report against the targets; add -- --cold to time a full parse with OCR
npm run case -- --out out   # command line: run both scenarios and write all outputs to out/
npm run build        # production build in dist/
```

After changing extraction, run `npm run prepare-case` to rebuild the reference case the web app loads (public/cases/tonbo/case.json).

## How it is built

TypeScript throughout. The same engine runs in the browser (React app) and in Node (command line and tests).

```
src/engine/
  ingest/      document register (checksum, version, owner, class), PDF/xlsx/JSON parsing, OCR fallback
  pdf/         text layout, table detection, section index
  extract/     field extraction per document type (RHP, exchange filings, anchor letter, ads, policy, exposure, snapshots)
  catalog/     field catalogue (350 fields, critical / non-critical / optional), periods, source hierarchy
  resolve/     reconciliation (precision-aware agreement, set-aside rules, conflicts), exposure linking, cross-checks
  calc/        141 deterministic calculations with guards
  policy/      rule set (configuration) evaluated against thresholds read from the policy text
  exceptions/  exception report
  narrative/   narrative drafted only from resolved, cited facts
  note/        IC note builder from the Mainboard / SME templates, section approval state
  review/      event log, replay, roles, maker-checker, approval staleness
  security/    confidentiality levels, role clearance, masking
  output/      IPO Working (exceljs), IC note (docx, pdfmake), exception report, audit export with hash chain
src/app/       React workspace: case list, new case, the 8 case screens, page viewer with highlights
src/cli/       Node runner, evaluation, case builder
tests/         unit tests and end-to-end tests on the reference case (gold set in data/gold/tonbo.json)
```

Changes from the idea pitch:

- **Stack.** The pitch planned Python, FastAPI, Streamlit and PostgreSQL. The prototype instead runs as a static web app. Files are parsed and stored in the browser (IndexedDB), so documents never leave the user's machine. That keeps the "data stays inside" promise without a server, and the same code runs on a bank server through the Node runner. PDF.js replaces PyMuPDF and pdfplumber, Tesseract.js replaces Tesseract, exceljs replaces openpyxl, and docx with pdfmake replaces python-docx.
- **Where AI is used.** Facts are read by layout-aware patterns, table parsing and OCR, then verified against the page. This is deterministic, so every number is reproducible and testable (rule 2). The narrative is drafted from the resolved facts only. A language model layer, for drafting text and answering questions over the pages with citations, can be added behind the same checks. Every number it writes would have to match a cited fact.

## Limits and next steps

- The Kannada advertisement (Vishwavani) is registered but not read: no Kannada OCR model is bundled.
- The abridged prospectus is registered but gives no values; its figures repeat the RHP.
- The outstanding litigation summary is not extracted (left as a missing non-critical field for the analyst).
- Users and roles are demo users without sign-in. A bank deployment would use the bank's identity provider and a server-side event store.
- Next: more Mainboard and SME cases for the gold set, BSE snapshots, and a bank-hosted language model for narrative and question answering.
