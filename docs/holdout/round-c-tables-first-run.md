# Round C: every table read against its source page (first reading)

Written on 2026-12-06, before any change to the code that reads tables. The tables below are exactly what the engine produced at commit `b533da7` (the table readers are unchanged since `5f6cff9`). This file is kept read-only, like the other first-run reports.

## Why this round

The gold values (`data/gold/*.json`) are numbers, dates, names and lists. A table-valued field has no gold value, so rounds A and B could not score it: a table with the right totals and the wrong rows passes every automatic check. In this round each table of all four cases was read by a person against the page it cites. Five fields hold a table read from the offer documents: selling shareholders, use of fresh issue proceeds, listed peers, anchor allocations and the first ten risk factors. That is 20 tables over the four cases.

## Result

| Case | Selling shareholders | Use of fresh issue proceeds | Listed peers | Anchor allocations | Risk factors |
|---|---|---|---|---|---|
| Tonbo (the case the engine was built on) | **1 cost wrong**, 2 costs missing, 1 name mis-cased | not applicable (right) | right | right | right |
| Crystal Crop Protection | missing, though on the cover page | missing, though in the RHP | **wrong** | missing (scanned letter) | right |
| EAAA India Alternatives | missing, though on the cover page | not applicable (right) | **wrong** | **wrong names and categories** | right |
| Maxwell Engineering Solutions | shown as missing; should be not applicable | missing, though in the RHP | missing, though in the RHP | missing (scanned letter) | right |

Of the 20 tables: 8 right, 4 wrong while presented as reliable, 7 missing although the document has them, 1 with the wrong status. On the three IPOs the engine was not built on: 4 of 15 right, 3 wrong, 7 missing, 1 with the wrong status.

Every figure that the gold set does cover was unaffected: the anchor totals, the investor counts, the peer P/E high, low and average, and the offer for sale share counts are read from other lines and are right. One calculation was affected: see EAAA below.

## What is wrong, table by table

### Tonbo: selling shareholders (RHP cover, pages 1 to 3)

The 13 names, categories and share counts are right. The cost of acquisition column is not:

- *Tiruvidaimarudhur Srivatsan Sivashankar and Meera Sivashankar* is shown with ₹147.15. That figure belongs to Ramesh Radhakrishnan. Both offer 80,000 shares, and the reader matched the cost to a row by its share count. The cover table does not list this shareholder at all; page 130 of the RHP (printed 125) gives ₹75.75.
- *Artiman Ventures Select 2014 L.P.* and *Artiman Ventures Select 2014 Principals Fund L.P.* have no cost. The cover table lists ten shareholders and refers to page 125 for the complete list, which gives ₹169.88 and ₹169.81.
- "Artiman Partners LLC" is shown as "Artiman Partners Llc".

| Selling shareholder | Category | Shares offered | Weighted average cost of acquisition (₹ per share) |
|---|---|---|---|
| Arvind Kondangi Lakshmikumar | Promoter | 1150000 | Nil |
| Ankit Kumar | Promoter | 580000 | 33.91 |
| Cecilia D’Souza | Promoter | 230000 | 33.91 |
| Vinimaya Advisory LLP | Promoter group | 339700 | 197.06 |
| Ceaq Technologies Private Limited | Investor | 4998100 | Nil |
| Ceaq Technologies Pte. Ltd. | Investor | 4155096 | 0.27 |
| Timothy Guy Mitchell | Investor | 208700 | Negligible |
| Artiman Partners Llc | Investor | 197350 | 147.19 |
| Amit Dilip Shah | Investor | 84600 | 172.73 |
| Ramesh Radhakrishnan | Investor | 80000 | 147.15 |
| Artiman Ventures Select 2014 L.P. | Investor | 69400 |  |
| Artiman Ventures Select 2014 Principals Fund L.P. | Investor | 1100 |  |
| Tiruvidaimarudhur Srivatsan Sivashankar and Meera Sivashankar | Other | 80000 | 147.15 |

### Crystal: listed peers (RHP page 190)

The page prints the columns in the order revenue, face value, closing price, P/E, basic EPS, diluted EPS, **NAV, RoNW**. The reader assumes the order of the Tonbo table (RoNW, then NAV), so the last two columns are under each other's heading: the issuer's NAV of ₹160.03 is shown as its RoNW, and its RoNW of 7.14% as its NAV. Also: the issuer row is named "Crystal Crop Protection Limited* Listed Peers**" (the group heading of the next rows ran into the name), the last row is a line of the notes under the table, and the "Basis" column is empty. The P/E column is in the right place, so the recomputed peer average (20.07) is right.

| Company | Basis | Revenue from operations (₹ mn) | Face value (₹) | Closing price (₹) | P/E (x) | EPS basic (₹) | EPS diluted (₹) | RoNW (%) | NAV per share (₹) |
|---|---|---|---|---|---|---|---|---|---|
| Crystal Crop Protection Limited* Listed Peers** |  | 31519.68 | 10 |  |  | 11.43 | 11.06 | 160.03 | 7.14 |
| Kaveri Seeds Company Limited |  | 13947.63 | 2 | 690.5 | 12.13 | 56.94 | 56.94 | 341.53 | 16.07 |
| Sumitomo Chemical India Limited |  | 32383.15 | 10 | 339.5 | 31.2 | 10.88 | 10.88 | 67.84 | 14.95 |
| Bayer Crop Science Limited |  | 56750 | 10 | 3485.25 | 22.73 | 153.35 | 153.35 | 659.89 | 19.15 |
| Rallis India Limited |  | 28966.5 | 1 | 188.5 | 19.93 | 9.46 | 9.46 | 104.4 | 6.16 |
| Dhanuka Agritech Limited |  | 20197.9 | 2 | 916.45 | 14.38 | 63.72 | 63.72 | 372.89 | 17.67 |
| created out of revaluation of assets, write-back of depreciation and amalgamation for the three months ended June |  |  | 2026 |  |  |  |  |  |  |

### EAAA: listed peers (RHP page 145)

The page prints face value, closing price, revenue, basic EPS, diluted EPS, NAV, P/E, RoNW. Every figure is therefore under the wrong heading: the column headed "P/E (x)" holds basic EPS, "Revenue" holds face value, and so on. The row for 360 One WAM Limited has no name ("360" was taken as a number, which also moved its figures one column along). The issuer row carries the group heading "Listed Peers" in its name.

Effect on a calculation: "Peer average P/E (recomputed from the peer table)" averaged the basic EPS column and gave 41.86x against the stated 39.89x, and the case raised a "reported figure differs from recalculation" exception that the documents do not justify.

| Company | Basis | Revenue from operations (₹ mn) | Face value (₹) | Closing price (₹) | P/E (x) | EPS basic (₹) | EPS diluted (₹) | RoNW (%) | NAV per share (₹) |
|---|---|---|---|---|---|---|---|---|---|
| EAAA India Alternatives Limited Listed Peers |  | 5 |  | 8695.4 | 41.26 | 40.36 | 163.69 |  | 25.97 |
|  |  | 360 |  |  |  | 1 | 1041.1 | 43616.2 | 30.16 |
| Aditya Birla Sun Life AMC Limited |  | 5 | 1004.9 | 18450.3 | 33.76 | 33.68 | 139.94 | 29.84 | 25.1 |
| Anand Rathi Wealth Limited |  | 5 | 2138.9 | 11488.25 | 47.87 | 47.17 | 120.23 | 90.69 | 47.54 |
| HDFC Asset Management Company Limited |  | 5 | 2245 | 41221.6 | 66.77 | 66.5 | 215.42 | 33.76 | 32.93 |
| Gaja Alternative Asset Management Limited |  | 5 | 145.1 | 1355.31 | 7.17 | 7.17 | 53.73 | 16.47 | 16.47 |
| Nippon Life India Asset Management Limited |  | 10 | 1039.4 | 27087.4 | 24.05 | 23.63 | 73.01 | 43.99 | 34.48 |
| Nuvama Wealth Management Limited |  | 2 | 1737.4 | 46306.9 | 57.59 | 56.06 | 226.37 | 30.99 | 27.34 |
| UTI Asset Management Company Limited |  | 10 | 877.2 | 16980.5 | 31.51 | 31.41 | 350.5 | 27.93 | 10.38 |
| ICICI Prudential Asset Management Company Limited |  | 1 | 3066.4 | 57646.3 | 66.73 | 66.73 | 84.39 | 45.95 | 85.8 |

### EAAA: anchor allocations (allocation letter, pages 1 to 3)

Shares, percentages, prices and amounts are right in all 26 rows, and they add up to the stated total. The names are not: 15 of 26 rows have part of a neighbouring row's name or have lost part of their own (rows 4 to 14, 21, 22, 24 and 25). In this letter an investor's name is printed above the line that carries its figures; in the Tonbo letter the figures sit at the middle of the name, and the reader assumes that everywhere. The category column is wrong as a result: the letter lists 13 mutual fund schemes in its second table, and only one row is marked "Domestic mutual fund", because categories are found by matching names between the two tables and the second table was read with the same fault (its serial numbers, printed on their own lines, were read as part of the names).

| S. No. | Anchor investor | Category | Shares allocated | % of anchor portion | Price (₹) | Amount (₹) |
|---|---|---|---|---|---|---|
| 1 | HDFC TRUSTEE COMPANY LIMITED-HDFC FLEXI CAP FUND | Other (FPI / other QIB) | 190188 | 8.8 | 1665 | 316663020 |
| 2 | HDFC LARGE AND MID CAP FUND | Other (FPI / other QIB) | 38043 | 1.76 | 1665 | 63341595 |
| 3 | SBI MIDCAP FUND | Other (FPI / other QIB) | 228231 | 10.56 | 1665 | 380004615 |
| 4 | ICICI PRUDENTIAL SMALLCAP FUND NIPPON LIFE INDIA TRUSTEE | Other (FPI / other QIB) | 228231 | 10.56 | 1665 | 380004615 |
| 5 | LTD- A/C NIPPON INDIA BANKING & FINANCIAL SERVICES FUND NIPPON LIFE INDIA TRUSTEE LTD-A/C NIPPON INDIA | Other (FPI / other QIB) | 114111 | 5.28 | 1665 | 189994815 |
| 6 | SMALL CAP FUND | Domestic mutual fund | 114120 | 5.28 | 1665 | 190009800 |
| 7 | KOTAK MAHINDRA TRUSTEE CO LTD A/C INFINITY HYBRID LONG-SHORT FUND KOTAK MAHINDRA | Other (FPI / other QIB) | 93096 | 4.31 | 1665 | 155004840 |
| 8 | TRUSTEE CO LTD A/C KOTAK SERVICES FUND GOVERNMENT PENSION | Other (FPI / other QIB) | 30033 | 1.39 | 1665 | 50004945 |
| 9 | FUND GLOBAL | Other (FPI / other QIB) | 60066 | 2.78 | 1665 | 100009890 |
| 10 | SCHRODER INTERNATIONAL SELECTION FUND INDIAN EQUITY SCHRODER INTERNATIONAL SELECTION FUND | Other (FPI / other QIB) | 55288 | 2.56 | 1665 | 92054520 |
| 11 | SUSTAINABLE ASIAN EQUITY BONITAS POOLED | Other (FPI / other QIB) | 55288 | 2.56 | 1665 | 92054520 |
| 12 | INVESTMENT FUND SERIES - DYNAMIC ASIAN EQUITY FUND | Other (FPI / other QIB) | 39491 | 1.83 | 1665 | 65752515 |
| 13 | CARNELIAN BHARAT AMRITKAAL FUND . BANDHAN INNOVATION | Other (FPI / other QIB) | 123129 | 5.69 | 1665 | 205009785 |
| 14 | FUND | Other (FPI / other QIB) | 96102 | 4.44 | 1665 | 160009830 |
| 15 | HSBC MUTUAL FUND - HSBC FLEXI CAP FUND | Other (FPI / other QIB) | 96102 | 4.44 | 1665 | 160009830 |
| 16 | ABAKKUS SMALL CAP FUND | Other (FPI / other QIB) | 96102 | 4.44 | 1665 | 160009830 |
| 17 | ACM GLOBAL FUND VCC | Other (FPI / other QIB) | 84087 | 3.89 | 1665 | 140004855 |
| 18 | HORNBILL ORCHID INDIA FUND | Other (FPI / other QIB) | 84087 | 3.89 | 1665 | 140004855 |
| 19 | UNIFI BCAD FUND | Other (FPI / other QIB) | 60066 | 2.78 | 1665 | 100009890 |
| 20 | 360 ONE EQUITY OPPORTUNITY FUND-SERIES 2 | Other (FPI / other QIB) | 66069 | 3.06 | 1665 | 110004885 |
| 21 | DYNASIF EQUITY EX-TOP 100 LONG SHORT FUND NUVAMA ENHANCED | Other (FPI / other QIB) | 60066 | 2.78 | 1665 | 100009890 |
| 22 | DYNAMIC GROWTH EQUITY (EDGE) FUND . | Other (FPI / other QIB) | 30033 | 1.39 | 1665 | 50004945 |
| 23 | TRUSTMF MULTI CAP FUND | Other (FPI / other QIB) | 30033 | 1.39 | 1665 | 50004945 |
| 24 | VISTA AXIS VCC-QUANT FUND BNP PARIBAS FINANCIAL | Other (FPI / other QIB) | 30033 | 1.39 | 1665 | 50004945 |
| 25 | MARKETS - ODI | Other (FPI / other QIB) | 30033 | 1.39 | 1665 | 50004945 |
| 26 | GOLDMAN SACHS BANK EUROPE SE - ODI | Other (FPI / other QIB) | 30033 | 1.39 | 1665 | 50004945 |

## Tables that are missing although the document has them

| Case | Field | Where it is | Why it was not read |
|---|---|---|---|
| Crystal | Selling shareholders | RHP cover page 1: one promoter selling shareholder, up to 3,702,694 shares, cost ₹23.51 | The reader takes names from the cover paragraph that lists each seller; here the paragraph words it differently and only the cover table has the row. As a result the shares offered by the promoter group, and the promoter holding after the offer, are not computed. |
| EAAA | Selling shareholders | RHP cover page 1: one promoter selling shareholder, shares left blank ([●]), up to ₹12,000 million, cost ₹54.45 | Same reason. |
| Crystal | Use of fresh issue proceeds | RHP page 165: three objects, two with amounts (₹2,479.42 million and ₹220.58 million) | The reader expects each row to end in its amount; here a column of blanks ([●]) follows the amount, and rows start with "(i)". |
| Maxwell | Use of fresh issue proceeds | RHP page 98: five objects, four with amounts ("Upto 1800.00" lakh and so on) | Amounts are written "Upto 1800.00" and blank columns follow. |
| Maxwell | Listed peers | RHP page 132 | Rows use "N.A." and percentages such as "-0.54%", and the table has six figure columns where the reader requires at least six plain numbers in a row. |
| Crystal | Anchor allocations | Allocation letter pages 1 and 2 (scanned): 17 investors | Read by OCR. The rows are broken across lines and some figures are garbled; the row reader finds no complete row. The number of anchor investors is missing for the same reason (this is the one gold value Crystal still misses). |
| Maxwell | Anchor allocations | Allocation letter pages 1 and 3 (scanned): 9 investors | Same; group separators are read as full stops ("1.13,600"). The number of anchor investors is the one gold value Maxwell still misses. |

## Wrong status

Maxwell is a fresh issue only (the cover table says "Offer for sale: Nil"). The offer for sale share count and the selling shareholder table are reported as missing fields. They should be zero and not applicable, as the fresh issue fields already are for an offer that is a sale only.

## What was right

- Risk factors: all four tables give the first ten risk factor headings with the right printed pages.
- Tonbo listed peers: six rows, all figures under the right headings ("NA" where the page prints NA).
- Tonbo anchor allocations: 43 rows with full names; 25 mutual fund schemes and 9 insurer or pension rows marked, as in the letter's own sub-tables.
- Use of fresh issue proceeds is correctly not applicable for Tonbo and EAAA (offers for sale).

