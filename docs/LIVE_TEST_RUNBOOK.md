# Live test runbook

At the finale (28 to 30 December 2026) the jury may hand over an IPO that VeriIPO has never seen. This page says what to bring, the steps in order with their measured times, what to show, and what to do when something fails. The numbers that count are those of this first run: the engine alone, the engine with the AI readings a person accepted, and the note after the analyst's review.

## 1. What to bring

| Item | Why | Check before leaving |
|---|---|---|
| A laptop with Chrome or Edge, a screen at least 1280 pixels wide, and its charger | VeriIPO runs in the browser: the files are read, OCR included, on the laptop | The live site opens and the reference case loads |
| The repository on the laptop, with `npm install` done (Node.js 20.19 or later) | The offline fallback (section 5) and the command line | `npm run dev` opens http://localhost:5173 and `npm run new-case -- --folder data/sources/watrana --date 2026-11-18 --amount 2 --out out/check` ends with "Time of each step" |
| The two live addresses: https://aureka-veriipo.azurewebsites.net and https://nice-flower-027e24600.3.azurestaticapps.net | The same build twice, on Azure | Both answer on the morning of the test |
| A language model connection | *Fill gaps with AI* and the other AI features | On the two Azure sites none is needed: they use the sites' own connection, limited to US$5 an hour from one computer and US$8 a day in all. As a fallback, an Anthropic API key of the team's own account, kept in a file on the laptop (never shown on screen, never typed into a shared machine) |
| A cost limit | Each run of *Fill gaps with AI* stops at the limit typed in its panel | Type 5 (US$) in *Cost limit*. The dry-run plan for one IPO was about US$3 for the first try and at most about US$5 (an estimate, from `--ai-plan` on Watrana: 50 gaps, 22 requests) |
| The bank's documents, if the jury gives them | The policy checks and exposure limits | Without them, press *Add the sample policy and exposure files*: the synthetic samples, labelled SYNTHETIC on every page |
| A USB stick with the repository and a recent set of outputs of the reference case | If the venue's network blocks the sites | Opens on another machine |

## 2. Getting the IPO's files

- **Given by the jury:** copy the folder as it is. Zip files can stay zipped.
- **Fetched by us from NSE:** the archives are at `https://nsearchives.nseindia.in/content/ipo/<KIND>_<SYMBOL>.zip`, where KIND is RHP, FORMS, ANCHOR, RATIOS (the price band advertisements), PREANCHOR_PARAMETERS and POSTANCHOR_PARAMETERS. On 17 December 2026 the archive answered at nsearchives.nseindia.in, while nsearchives.nseindia.com answered 503 (try both). Download them in a browser; they can be dropped on *New case* without unzipping.

## 3. The steps, with times

Times below were measured on this laptop (an Apple Mac) with the browser pane in the background, which slows OCR; a browser in front is faster. "Measured" means timed on a real run; anything else is labelled.

| # | Where | What to do | Time |
|---|---|---|---|
| 1 | Top right | Sign in as Priya Sharma, DCM analyst (the maker) | seconds |
| 2 | Home, *New case* | Drop the IPO's folder or its zip files on the page (or *Choose files* / *Choose a folder*). Each file's type is guessed from its name and first page; a scanned first page is read by OCR at once. Wait until the note under the Ingest button goes | Measured on Watrana's six zip files (11 files): listed in 3 s; the four scanned first pages read in 50 s |
| 3 | The file table | Check each type and class. Only documents classed PUBLIC are ever sent to a model. The application forms and the General Information Document stay *Other* and give no values; they can be removed. If the bank's documents are not at hand, press *Add the sample policy and exposure files* | 1 minute |
| 4 | The form above | Appraisal date: the day of the test, or the day after the anchor allocation for an IPO that has closed. Proposed investment in ₹ crore. The board is set from the prospectus cover for an SME issue | 30 seconds |
| 5 | *Ingest* | Builds the case: every page read, scanned pages by OCR, values extracted, reconciled, calculated, policy checked | Measured in the browser on Watrana (11 files, 543 pages, 10 by OCR): 172 s with the pane in the background. On three IPOs never read before, from the command line: 162 to 440 s, almost all of it OCR of the scanned advertisements ([rehearsal](rehearsal.md)) |
| 6 | *Overview* | Document health (chapters, periods, OCR pages), values in use, traceability, open items. Write down the counts: this is **the engine alone** | 1 minute |
| 7 | *Extracted fields*, panel *Fill gaps with AI* | *Show the plan first* (no request is sent), check the cost, then *Fill gaps with AI*. Each answer is checked against its page; nothing is used until a person accepts it | Not yet measured live (no key on the build machine); the plan for Watrana was 22 requests |
| 8 | *Review queue* | One row per decision, beside its page. Accept all checked AI readings with one reason; decide each conflict alone (never in bulk); *Enter by hand* a missing value with its page; *Try again with more pages* where the model found nothing | Target 15 minutes for one IPO; not yet timed with an analyst |
| 9 | *Calculations*, *Policy checks* | Formulas with their inputs and pages; every limit with the clause text | 2 minutes |
| 10 | *IC note* | Export the IPO working (.xlsx), the note (.docx and .pdf), the exception report | 1 minute |
| 11 | *Audit trail* | The chain check shows *Verified*; *Compare versions* puts the version before the review beside the last one | 1 minute |

**From the command line** (same engine, no browser): put the files in a folder and run

```bash
npm run new-case -- --folder <folder> --date <YYYY-MM-DD> --amount <crore> --out out/<case> --ai-plan
```

It finds the files (zip files are unpacked beside the outputs), sets each type from its name and first page, adds the sample policy and exposure files when the folder has none, builds the case, writes the six outputs and prints the time of each step and the plan of *Fill gaps with AI*. A case read before takes about 1.5 s; a new IPO's time is that of reading it (section 6).

## 4. What to show the jury

1. **The numbers before and after the review**, in this order, from *Overview* and the *Review queue*: values in use and gaps with the engine alone (step 6); after the checked AI readings were accepted (step 8); after the review. Do not mix them.
2. **The page for any value**: open a value on *Extracted fields*; the page opens with the quoted line marked. Ask the jury to pick one.
3. **The audit trail**: every decision with who, when and why; the chain check; *Compare versions*.
4. **What we know about first runs** (from `docs/EVALUATION.md`): on IPOs never seen before, the first run found 56.6% of the hand-checked values in round D, 57.8% in round E, 82.6% in round F (166 of 201, one wrong value presented as reliable) and 78.1% in round G (168 of 215, none wrong; its answer keys are one reader's drafts). These are first runs; the after-fix figures are higher and must not be quoted as first-run figures.

## 5. When something fails

| What fails | What the screen shows | What to do |
|---|---|---|
| OCR of a page | The document's record says "OCR failed on page N"; values from that page are missing and listed as exceptions | On the Azure sites, tick cloud OCR before *Ingest* (public documents only). Or *Enter by hand* the value from the page in the *Review queue*: the page is shown beside the form |
| A scanned first page cannot be read | The file's row says "the scanned first page could not be read: check the type" | Set the type and class by hand before *Ingest* |
| A file has the wrong type after the ingest | The *Documents* screen | Start a new case with the type corrected: the type decides which reader reads a file |
| The model (network, limit, refusal) | The *Fill gaps with AI* panel shows the error of each request; nothing is changed | The engine's values stand. Wait and press again (the sites' limit is per hour), or set up the team's own key in the AI settings, or go on without AI and say so: quote the engine-alone and after-review numbers |
| The site, or the venue's network | The page does not load | Run `npm run dev` on the laptop and open http://localhost:5173: everything but the AI features and cloud OCR works offline (the OCR files are part of the site) |
| The browser runs slowly on a very large prospectus | Ingest takes far longer than the times above | Close other tabs, or run the command line (section 3) and open its outputs |

## 6. Rehearsal

The command-line flow was rehearsed on three IPOs the engine had not seen (round G, 17 and 18 December 2026), and the web flow on an earlier IPO from its NSE zip files; the times, the results and every failure are in [rehearsal.md](rehearsal.md). Not rehearsed yet: *Fill gaps with AI* live (no key on the machine) and the review by an analyst against the clock.
