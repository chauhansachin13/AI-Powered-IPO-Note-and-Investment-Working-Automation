# Round C: every table read against its source page (after fixes)

Written on 2026-12-07, after the fixes. The first reading, made before any change to the table readers, is in [round-c-tables-first-run.md](round-c-tables-first-run.md) and is kept unchanged.

Every table field of the four cases was produced again by the engine and compared, row by row, with the text of the page it cites. The anchor letters of Crystal and Maxwell are scans, so their tables were also compared with the page image.

The fixes were made while looking at these same tables, so this report shows the tables are now read right; it does not show how a new IPO would do. The first reading is the estimate for a new IPO, as with the gold values in rounds A and B.

## Result

| Case | Selling shareholders | Use of fresh issue proceeds | Listed peers | Anchor allocations | Risk factors |
|---|---|---|---|---|---|
| Tonbo (the case the engine was built on) | right | not applicable (right) | right | right | right |
| Crystal Crop Protection | right | right | right | still missing (scanned letter, see below) | right |
| EAAA India Alternatives | right | not applicable (right) | right; two printed P/E figures flagged | right | right |
| Maxwell Engineering Solutions | not applicable (right) | right | right | read, marked low confidence: figures right, 3 of 9 names need a person | right |

Of the 20 tables: 18 right, 1 read and marked for a person to confirm the names, 1 still missing. None is wrong while presented as reliable. The first reading had 8 right, 4 wrong, 7 missing and 1 with the wrong status.

On the 15 tables of the three IPOs the engine was not built on: 13 right, 1 marked for a person, 1 missing (first reading: 4 right, 3 wrong, 7 missing, 1 with the wrong status).

## What changed in the code

Every change is a general rule for a layout or a wording. None holds a value, a name or a page number for one case. Tonbo stays at 102/102 and the three other cases at 214 of 215 gold values, none wrong.

- **Selling shareholders.** A cost of acquisition is matched to a seller by name, never by the number of shares (two Tonbo sellers both offer 80,000 shares). Sellers the cover table leaves out get their cost from the RHP's table of weighted average cost of acquisition, and only if that table agrees with the cover table on every seller both list. Names keep their printed capitals (LLC, CEAQ). The cover table is read when no cover paragraph names the sellers, including a sale stated as an amount with the share count left blank. An issue with no offer for sale states zero shares offered, and the seller table is not applicable.
- **Use of fresh issue proceeds.** The table is read by its columns: rows that start with (i) or (ii), amounts written "Upto 1800.00", columns of blanks ([●]) after the amount, and the unit from the column heading (₹ million or ₹ lakh). An amount left blank in the RHP is shown as left blank.
- **Listed peers.** Figures are placed under the headings the page prints, in the page's own order. Group headings ("Listed Peers") and lines of the notes under the table are not taken as rows, a name that starts with a number (360 One WAM) is kept, and "N.A.", negative figures and percentages are read. Each peer row's printed P/E is compared with closing price ÷ EPS, and rows that differ are listed with the table.
- **Anchor allocations.** An investor name printed above the line with its figures is joined to that row, and serial numbers printed on their own lines are not read as part of a name. Categories come from the letter's own mutual fund and insurer tables, and the table states whether every row of those tables matched a row of the main table. A second reader for scanned letters takes a row only when its figures agree through the allocation price (shares × price = amount), and a table only when its rows add up exactly to the total allocated. Names read from a scan are always marked for a person to confirm.

## Table by table

### Tonbo: selling shareholders (RHP cover, pages 1 to 3, and page 130)

All 13 rows are right. The cover table lists 10 of the 13 sellers. The costs of the other three come from the table of weighted average cost of acquisition on page 130 (printed 125), which agrees with the cover table on all 8 sellers both list. For the Sivashankars that table gives 603,400 shares held at ₹75.75; its last two columns (353,500 shares acquired in the last year at ₹2.00) are a different measure and are not used, as for every other seller.

| Selling shareholder | Category | Shares offered | Weighted average cost of acquisition (₹ per share) |
|---|---|---|---|
| Arvind Kondangi Lakshmikumar | Promoter | 1150000 | Nil |
| Ankit Kumar | Promoter | 580000 | 33.91 |
| Cecilia D’Souza | Promoter | 230000 | 33.91 |
| Vinimaya Advisory LLP | Promoter group | 339700 | 197.06 |
| CEAQ Technologies Private Limited | Investor | 4998100 | Nil |
| CEAQ Technologies Pte. Ltd. | Investor | 4155096 | 0.27 |
| Timothy Guy Mitchell | Investor | 208700 | Negligible |
| Artiman Partners LLC | Investor | 197350 | 147.19 |
| Amit Dilip Shah | Investor | 84600 | 172.73 |
| Ramesh Radhakrishnan | Investor | 80000 | 147.15 |
| Artiman Ventures Select 2014 L.P. | Investor | 69400 | 169.88 |
| Artiman Ventures Select 2014 Principals Fund L.P. | Investor | 1100 | 169.81 |
| Tiruvidaimarudhur Srivatsan Sivashankar and Meera Sivashankar | Other | 80000 | 75.75 |

### Crystal: selling shareholders, use of proceeds, listed peers

- Selling shareholders (cover page 1): one row, Ankur Aggarwal, promoter, up to 3,702,694 shares, ₹23.51, as printed.
- Use of fresh issue proceeds (page 165): (i) repayment or pre-payment of borrowings ₹2,479.42 million; (ii) investment in Saffire Crop Science Private Limited ₹220.58 million; (iii) unidentified acquisitions and general corporate purposes, left blank in the RHP.
- Listed peers (page 190): every figure is under its printed heading. The issuer shows NAV ₹160.03 and RoNW 7.14%, as printed (they were swapped on the first reading). The issuer row has a clean name and the notes line is gone. The printed P/E equals closing price ÷ EPS in all 5 peer rows, and the recomputed peer average is still 20.07.

### Crystal: anchor allocations (still missing)

The letter is a scan. Fifteen rows on pages 1 and 2 pass the arithmetic check, and they add up to 46,15,177 of the 49,98,708 shares allocated. At least one row did not read, so neither the table nor the number of anchor investors is stated. That number (17) is the one Crystal gold value still missing.

The reason is in the reading notes of the letter (Documents screen, and the Sources sheet of the IPO Working). The missing-field exception itself says only "Not found in any ingested source", which understates it.

### EAAA: selling shareholders, listed peers, anchor allocations

- Selling shareholders (cover page 1): Edelweiss Securities and Investments Private Limited, promoter, cost ₹54.45. The share count is left blank in the RHP and the sale is stated as up to ₹12,000 million, which is what the table shows.
- Listed peers (page 145): every figure is under its printed heading (face value, closing price, revenue, basic EPS, diluted EPS, NAV, P/E, RoNW). The 360 One WAM Limited row has its name and its figures. The row check flags 2 of 9 peers:
  - Anand Rathi Wealth Limited: printed P/E 90.69, closing price ÷ EPS 45.34. Note vii) under the table explains it: the P/E allows for a one-for-one bonus issue (2,138.90 ÷ (47.17 ÷ 2) = 90.69).
  - Gaja Alternative Asset Management Limited: printed P/E 16.47, closing price ÷ diluted EPS 20.24. No note explains it. 16.47 is also that row's RoNW, and with 20.24 in its place the column averages 39.90x, within rounding of the stated 39.89x. So the 16.47 looks like a slip in the RHP.
  - Effect: the peer average recomputed from the printed P/E column is 39.48x against the stated 39.89x, and the case raises "reported figure differs from recalculation". The document now explains that exception. On the first reading it came from the wrong column (41.86x).
- Anchor allocations (letter pages 1 to 3): all 26 names are as printed, and the figures are unchanged and add up to 21,62,161. The 13 rows marked "Domestic mutual fund" are exactly the 13 schemes in the letter's own mutual fund table on page 3.

### Maxwell: selling shareholders, use of proceeds, listed peers

- Selling shareholders: not applicable. The issue is a fresh issue only ("Offer for sale: Nil"), and the offer for sale is stated as zero shares, so the free-float check computes.
- Use of fresh issue proceeds (page 98, printed 93), in ₹ lakh: machinery and equipment up to 1,800.00; office building and manufacturing facility up to 650.00; repayment of borrowings up to 430.00; working capital up to 1,400.00; general corporate purposes left blank in the RHP.
- Listed peers (page 132): three rows as printed. Kabra Extrusion Technik: basic EPS -0.70, P/E N.A., RoNW -0.54%. Omnitech Engineering: P/E 99.00. Sunita Tools: P/E 100.65.
- The RHP contradicts itself here. Page 131 says "There are no Listed Peer of the Company for Comparison as on date" and gives an industry P/E with highest 5,325.45, lowest -163.35 and average 32.69. None of these matches the table on the next page. The case raises "reported figure differs from recalculation" (99.825x against 32.69x). VeriIPO shows what each page prints and leaves the conflict to a person.

### Maxwell: anchor allocations (read, marked low confidence)

The letter is a scan that prints the table twice (pages 1 and 3). The reader takes the copy it read with more confidence and compares the other. Every row passes the arithmetic check (shares × ₹158 = amount), and the shares add up to 10,24,000, the stated total. The figures are right. The table is marked low confidence because names read from a scan cannot be checked by arithmetic, and its note asks for the names to be confirmed against the letter. Categories are not assigned, as the letter's mutual fund table reads "NA".

Compared with the page image, 6 of the 9 names are as printed and 3 differ:

| S. No. | As VeriIPO reads it | As the page image shows it | Shares | Amount (₹) |
|---|---|---|---|---|
| 1 | Fortune Hands Growth Fund - Fortune Hands Growth Fund Scheme | ... Fund Scheme 1 (the "1" on a line of its own) | 113600 | 17948800 |
| 2 | Sanshi Fund - 1 | same | 160000 | 25280000 |
| 3 | Ashika Global Finance Private Limited | same | 70400 | 11123200 |
| 4 | Sunrise India Growth Trust- Sunrise India Growth Fund | same | 64000 | 10112000 |
| 5 | Flumen Investment Trust - 1729 Growth Fund | ... 1729 Growth Fund I | 137600 | 21740800 |
| 6 | Nova Global Opportunities Fund PCC - Touchstone | same | 96800 | 15294400 |
| 7 | Sunrise Investment Trust- Sunrise Investment Opportunities Fund | same | 127200 | 20097600 |
| 8 | Amesta Global Opportunities Fund PCC - Amesta Global Fund 1 | "Amesta" or "Arnesta": the scan is not clear enough to tell | 127200 | 20097600 |
| 9 | Finwave Global Opportunities Fund | same | 127200 | 20097600 |

A last "1" or "I" at the end of a cell looks like the table's border line when read by OCR. The reader cannot tell the two apart, which is why names from a scan are always marked for a person.

### Risk factors (all four cases)

These are unchanged and still right. Each case gives its first ten risk factor headings with the printed page of each.

## Still open

- Crystal's anchor table and investor count are not read from the scan. The missing-field exception could point to the reading note that gives the reason.
- Maxwell's anchor names: 3 of 9 need a person to confirm. They are marked low confidence.
- Two inconsistencies in the source documents are shown as exceptions and not corrected: EAAA's printed P/E for Gaja, and Maxwell's industry P/E against its own peer table.
