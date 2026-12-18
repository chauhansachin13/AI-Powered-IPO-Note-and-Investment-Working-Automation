# Rehearsal of the live test

The finale may hand over an IPO VeriIPO has never seen. On 17 and 18 December 2026 that was rehearsed with three IPOs nobody had worked on: their files were downloaded from NSE, their answer keys were written from the pages, and only then was the engine run on them, once, in one step. This page gives what was measured. The steps for the day itself are in [LIVE_TEST_RUNBOOK.md](LIVE_TEST_RUNBOOK.md).

## The three IPOs (round G)

| Case | Company | Board | Files from NSE | Bid period |
|---|---|---|---|---|
| veritas | Veritas Finance Limited (a non-banking finance company) | Mainboard | 10 PDFs in 6 zip files | 9 to 11 December 2026 |
| acol | Aditya Creative Ornaments Limited | SME (NSE Emerge) | 11 PDFs in 6 zip files | 9 to 11 December 2026 |
| mehta | Mehta Hitech Industries Limited | Mainboard | 10 PDFs in 6 zip files | 8 to 10 December 2026 |

They were chosen because they had closed most recently on NSE when the round started. The files are the exchange's own archives (prospectus, abridged prospectus, General Information Document, application forms, anchor allocation letter, price band advertisements, pre- and post-anchor issue information), unpacked as published.

## How it was run

1. The engine was frozen before any of the three was read: the code at that moment was kept as it was (commit `3016326`, kept locally), and the first run used that copy.
2. The answer keys were written first, one per IPO, by reading the pages with PDF readers separate from the engine (and the page images where a page is a scan): 65 values for Veritas (and 3 that depend on the final price), 75 for Aditya, 75 for Mehta. Each key was written by one reader and has not yet been checked by a second person, so a value counted right or wrong may still move when it is.
3. Each IPO was then run from its folder in one step, as a person would at the live test, with nothing typed but the appraisal date (the anchor allocation date) and the proposed amount (₹20 crore on the Mainboard, ₹2 crore on SME):

   ```bash
   npm run new-case -- --folder data/sources/veritas --id veritas --date 2026-12-08 --amount 20 --out out/round-g --ai-plan
   ```

   No file had been read before, so every page was read and every scanned page OCR'd during the run (nothing came from the cache).
4. The outputs were scored against the answer keys (`npm run holdout -- --case veritas --case acol --case mehta --manifests out/round-g --gold data/gold-drafts`) and the report saved as [holdout/round-g-first-run.md](holdout/round-g-first-run.md), read-only. Only after that were the documents opened to look for what had been missed.

## Time to the first draft

Measured as wall-clock time of the one-step command on this laptop (Apple Mac), from start to the six output files.

| Case | Pages read | Pages read by OCR | Reading the files | Extract, reconcile, calculate, check the policy | Write the six outputs | In all |
|---|---|---|---|---|---|---|
| veritas | 660 | 21 | 344.2 s | 1.1 s | 0.5 s | 347 s |
| acol | 513 | 36 | 438.0 s | 0.8 s | 0.4 s | 440 s |
| mehta | 718 | 15 | 159.2 s | 0.9 s | 0.5 s | 162 s |

Almost all of it is OCR: each scanned advertisement page took 25 to 50 seconds, because every scanned page is read twice and its rupee amounts a third time (the checks of WP8). A page with a text layer takes milliseconds. The type of every file was set from its name or its first page without a mistake (31 of 31), and the board from the prospectus cover (SME for Aditya).

The same flow in the web app was rehearsed on a case read before (Watrana, from its six NSE zip files dropped at once): the files were listed in 3 seconds; the four scanned first pages were read and typed in 50 seconds, before ingesting; the 11 files (543 pages, 10 by OCR) were ingested in 172 seconds with the browser pane in the background, and 13 files with the sample policy and exposure files in 281 seconds. *Fill gaps with AI, Show the plan first* then gave 20 requests carrying 181 pages, about US$2.65 at list prices.

## Values right: first run, then after fixes

| | Values in the answer keys | Right | Wrong, presented as reliable | Wrong, flagged for a person | Reported as a gap |
|---|---|---|---|---|---|
| **First run** (engine alone, frozen) | 215 | 168 (78.1%) | 0 | 0 | 47 |
| veritas | 65 | 62 (95.4%) | 0 | 0 | 3 |
| acol | 75 | 43 (57.3%) | 0 | 0 | 32 |
| mehta | 75 | 63 (84.0%) | 0 | 0 | 12 |
| **After general fixes** (not a first-run figure) | 215 | 212 (98.6%) | 0 | 0 | 3 |
| **After the merge with the Round 3 OCR work** (18 December) | 215 | 215 (100%) | 0 | 0 | 0 |

Every value presented as reliable was right on the first run (158 of 158), after the fixes (179 of 179) and after the merge (214 of 214). The first run is the number to quote for an IPO the engine has not seen; the second is development data now.

No value of the engine was later found wrong on the pages. Every miss was a gap the engine reported as one, so the analyst knew where to look.

Not measured yet: the engine with checked AI suggestions (no API key was on the machine; the dry-run plans, which send nothing, were 22, 33 and 20 first requests, estimated at about US$3.07, US$4.53 and US$2.24 at list prices, and Veritas's scanned anchor letter would add 4 page images), and the time an analyst takes to review (that needs a person; WP11).

## Sections, calculations and the policy outcome

| Case | Note sections populated (first run → after fixes) | Calculations computed (first run → after fixes) | Critical fields missing (first run → after fixes) |
|---|---|---|---|
| veritas | 100.0% → 100.0% | 53 of 165 → 53 of 165 | 11 → 11 |
| acol | 82.4% → 94.1% | 31 of 140 → 110 of 140 | 46 → 5 |
| mehta | 66.7% → 77.8% | 93 of 141 → 103 of 141 | 8 → 4 |

Veritas is a lender: its balance sheet has no current/non-current split and no trade receivables or inventories, so the calculations that need them cannot be made and its "missing" fields are mostly fields a lender does not report. Mehta prints no credit rating, which several note sections need.

The policy outcome, against the synthetic policy and exposure samples, was the same for all three before and after the fixes: the conclusion is withheld, because the exposure limits (R6, R8 to R11) need the bank's own exposure figures, which the samples are not.

## Every failure of the first run, and its fix

All fixes are general (a format or wording, never a value of one case), each has a test that fails on the old code, and none changed a value on the twelve earlier IPOs or on Tonbo.

| Missed on the first run | Why | Fix |
|---|---|---|
| Aditya: balance sheet and cash flow for every period (18 values) | Its statements date their columns "30-09-26", "31-03-26": a year in two figures was not read | Dates with a two-figure year are read; so are financial years printed as "FY 2023-24" (read as the year that ends then, FY2024; before, the start year) |
| Aditya: profit before tax (2) | Its statement says "Net Profit before tax (G=E-F)", a wording the reader excluded | That exclusion is removed (the cash flow line it guarded against is excluded by its own words) |
| Aditya: identity number, bid opening and closing dates (3) | The cover prints "CIN:" and its programme box puts the weekday in the label's cell | Both forms are read; the weekday must still match the date |
| Aditya: offer size, P/E and market value from the advertisement (6) | OCR read the rupee sign as "2" in "(₹ in Lakhs)", the table says "Total Issue Size", the P/E sentence puts each figure before "at the floor/cap price", and one amount lost its separators ("550776") | Each form is read; an amount without separators is taken only when its digits are exactly the shares at that price times the price, and it is flagged for a person |
| Aditya: net asset value per share (1) | "As of March 31, 2026" | "As of" is read with "As on" and "As at" |
| Aditya, Mehta: no shares to mutual funds (4) | Two new wordings ("no equity shares are allocated to Domestic Mutual Fund", "No Mutual Fund scheme have applied") | Both are read |
| Mehta: anchor price and number of anchor investors (2) | "allocation of an aggregate of N shares"; the table prints no % sign or paise, and two rows have their figures split over two lines | Each is read; a split row is joined only when its figures agree by arithmetic |
| Mehta: total offer shares (1) | A fixed size ("offering of 6,396,000 equity shares", no "up to") | Read |
| Mehta: market value and post-issue shares, P/E at the floor (4) | "Market Capitalisation of Company" (no "the"); "financial year ended 2026" | Read |
| Mehta: industry P/E highest and lowest (2) | Each row prints the P/E, then the company and its face value | The figure under the P/E column heading is read |
| Mehta: PAT margin (1) | A label printed half above and half below its figures | A label line much closer to the row above than to the next is that row's |
| (found while fixing) A J Packaging, an earlier IPO | Fixing the label above made a table of accounting ratios readable, and that table's columns came out shifted by one, because its figures sit flush left under wider headings | A heading is placed over the column whose figures it spans |
| Veritas: number of anchor investors, mutual fund shares and share (3) | The anchor letter is a scan whose table OCR breaks apart | Not fixed by this round. Read since the Round 3 OCR work merged on 18 December (two OCR readings of a scanned table fused and checked by arithmetic), work done apart from this round |

## What this says about the live test

- Run in one step on three IPOs it had never seen, the engine found 78.1% of the checked values on its first run and presented none wrongly; it named every gap. The first-run figures of the earlier rounds were 56.6% (D), 57.8% (E) and 82.6% (F).
- The time to a first draft is reading time, 3 to 8 minutes for an IPO with scanned advertisements, most of it OCR.
- What will be missing on the day is most likely in a new layout or wording of a table, or on a scanned page; the review queue lists each such gap with its page.
