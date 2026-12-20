# Robustness bench: print forms (20 December 2026)

Measured with `scripts/robustness-bench.ts` on commit `91e4a1d`. Each rule rewrites the parsed pages of a case's offer documents into another common print form without changing the meaning; the case is built again and scored against the same hand-checked values. "Kept" counts the values that were right as printed and are still right after the rewrite. The method and its limits are in `docs/EVALUATION.md`, section 18. These are stress forms applied to every matching cell at once, not a first run on a new IPO.

## Tonbo and the twelve earlier IPOs

Values right as printed: 959 of 960 hand-checked values.

| Rule | What is rewritten | Cells rewritten | Kept | Lost | Of those, wrong while presented as reliable |
|---|---|---|---|---|---|
| dates-day-month-year | every date written "31 March 2026" | 22,536 | 946 of 959 | 13 | 0 |
| dates-ordinal | every date written "31st March, 2026" | 24,259 | 946 of 959 | 13 | 0 |
| dates-month-day-year | every date written "March 31, 2026" | 6,849 | 959 of 959 | 0 | 0 |
| dates-dots | every date written "31.03.2026" | 23,254 | 954 of 959 | 5 | 0 |
| dates-slashes | every date written "31/03/2026" | 24,093 | 954 of 959 | 5 | 0 |
| dates-short | every date written "31-Mar-26" | 24,689 | 867 of 959 | 92 | 4 |
| fiscal-word | every financial year written "Fiscal 2026" | 2,950 | 959 of 959 | 0 | 0 |
| fiscal-fy | every financial year written "FY 2026" | 6,856 | 959 of 959 | 0 | 0 |
| fiscal-range | every financial year written "FY 2025-26" | 7,008 | 959 of 959 | 0 | 0 |
| fiscal-short | every financial year written "FY26" | 6,569 | 955 of 959 | 4 | 0 |
| fiscal-financial-year | every financial year written "Financial Year 2025-26" | 7,189 | 959 of 959 | 0 | 0 |
| offer-issue | "Offer" and "Issue" exchanged (Offer Price and Issue Price, Bid/Offer and Bid/Issue) | 16,016 | 958 of 959 | 1 | 0 |
| rupee-rs | the rupee sign written "Rs." | 15,794 | 957 of 959 | 2 | 0 |
| rupee-inr | the rupee sign written "INR" | 15,794 | 947 of 959 | 12 | 1 |
| rupee-backtick | the rupee sign read as "`" (a font that prints the sign on the backtick key) | 15,794 | 943 of 959 | 16 | 1 |
| rs-rupee | "Rs." written with the rupee sign | 1,266 | 953 of 959 | 6 | 0 |
| scale-plural | "million", "lakhs" and "crore" in the other number ("millions", "lakh", "crores") | 12,215 | 958 of 959 | 1 | 0 |
| scale-lacs | "lakh" written "lac" | 2,411 | 950 of 959 | 9 | 0 |
| scale-short | "million" written "mn" and "crore" written "cr" | 10,392 | 923 of 959 | 36 | 0 |
| negatives-minus | a negative figure in brackets written with a minus sign | 8,069 | 959 of 959 | 0 | 0 |
| grouping-thousands | figures grouped in thousands (1,234,567) where they were grouped the Indian way | 4,085 | 958 of 959 | 1 | 0 |
| grouping-indian | figures grouped the Indian way (12,34,567) where they were grouped in thousands | 5,974 | 958 of 959 | 1 | 0 |
| labels-upper | the label of every table row in capitals | 24,000 | 959 of 959 | 0 | 0 |
| labels-title | the label of every table row With Each Word Capitalised | 15,888 | 959 of 959 | 0 | 0 |
| labels-sentence | the label of every table row in lower case after its first letter | 14,459 | 959 of 959 | 0 | 0 |
| dashes-hyphen | every dash written as a hyphen | 4,988 | 959 of 959 | 0 | 0 |
| dashes-en | the hyphen inside a word written as an en dash (Pre–Offer, Non–current) | 0 | 959 of 959 | 0 | 0 |
| dashes-nonbreaking | the hyphen inside a word written as a non-breaking hyphen (U+2011) | 0 | 959 of 959 | 0 | 0 |
| minus-sign | a negative figure in brackets written with a true minus sign (U+2212) | 8,069 | 959 of 959 | 0 | 0 |
| negatives-en-dash | a negative figure in brackets written with an en dash before it | 8,069 | 959 of 959 | 0 | 0 |
| hyphen-space | the hyphen inside a word written as a space (Pre Offer, Non current) | 9,673 | 959 of 959 | 0 | 0 |
| slash-spaced | a slash between words written with spaces (Bid / Offer, P / E) | 11,073 | 956 of 959 | 3 | 0 |
| colon-spaced | a colon written with a space before it | 18,601 | 959 of 959 | 0 | 0 |
| ampersand | "and" between two words of a heading written "&" | 14,761 | 955 of 959 | 4 | 0 |
| ampersand-and | "&" between two words written "and" | 2,700 | 958 of 959 | 1 | 1 |
| quotes-straight | curly quotation marks written straight | 21,867 | 959 of 959 | 0 | 0 |
| quotes-curly | straight quotation marks written curly | 2,486 | 959 of 959 | 0 | 0 |
| limited-ltd | "Limited" written "Ltd." | 13,849 | 959 of 959 | 0 | 0 |
| percent-word | the per cent sign after a figure written with a space before it | 27,785 | 956 of 959 | 3 | 2 |
| **all rules** | | | **37173 of 37401 (99.39%)** | **228** | **9** |

Values lost, by rule (case:field, and how it came out: missing, conflict (two readings put to a person), wrong-flagged (wrong and marked for review) or wrong (wrong while presented as reliable)); "gained" lists a value that is right only when rewritten:

- `dates-day-month-year`: lost 13 {'missing': 13}: ajpack:anchor.date (missing), atomberg:fin.epsDiluted@FY2026 (missing), atomberg:anchor.date (missing), crystal:issue.openDate (missing), crystal:anchor.date (missing), eaaa:anchor.date (missing), fibe:anchor.date (missing), foodlink:anchor.date (missing), lalbaba:anchor.date (missing), mahacoal:anchor.date (missing), swara:anchor.date (missing), tonbo:anchor.date (missing), watrana:issue.anchorBidDate (missing)
- `dates-ordinal`: lost 13 {'missing': 13}: ajpack:anchor.date (missing), atomberg:fin.epsDiluted@FY2026 (missing), atomberg:anchor.date (missing), crystal:issue.openDate (missing), crystal:anchor.date (missing), eaaa:anchor.date (missing), fibe:anchor.date (missing), foodlink:anchor.date (missing), lalbaba:anchor.date (missing), mahacoal:anchor.date (missing), swara:anchor.date (missing), tonbo:anchor.date (missing), watrana:issue.anchorBidDate (missing)
- `dates-dots`: lost 5 {'missing': 5}: atomberg:fin.epsBasic@FY2026 (missing), atomberg:fin.epsDiluted@FY2026 (missing), crystal:issue.openDate (missing), maxwell:val.navPerShare@FY2026 (missing), watrana:issue.anchorBidDate (missing)
- `dates-slashes`: lost 5 {'missing': 5}: atomberg:fin.epsBasic@FY2026 (missing), atomberg:fin.epsDiluted@FY2026 (missing), crystal:issue.openDate (missing), maxwell:val.navPerShare@FY2026 (missing), watrana:issue.anchorBidDate (missing)
- `dates-short`: lost 92 {'missing': 84, 'wrong': 4, 'conflict': 3, 'wrong-flagged': 1}: ajpack:issue.rhpDate (missing), ajpack:issue.anchorBidDate (missing), ajpack:issue.openDate (wrong), ajpack:fin.financeCost@FY2026 (missing), ajpack:fin.depreciation@FY2026 (missing), ajpack:fin.pbt@FY2025 (missing), ajpack:fin.pbt@FY2026 (missing), ajpack:fin.totalAssets@FY2026 (missing), ajpack:fin.totalAssets@3M2026-06 (missing), ajpack:fin.ltBorrowings@FY2026 (missing), ajpack:fin.stBorrowings@FY2026 (missing), ajpack:fin.inventories@FY2026 (missing), ajpack:fin.tradeReceivables@FY2026 (missing), ajpack:fin.cash@FY2026 (missing), ajpack:fin.cfo@FY2024 (conflict), ajpack:fin.cfo@FY2025 (conflict), ajpack:anchor.date (missing), atomberg:issue.rhpDate (missing), atomberg:issue.anchorBidDate (missing), atomberg:fin.epsBasic@FY2026 (wrong-flagged), atomberg:fin.epsDiluted@FY2026 (missing), atomberg:anchor.date (missing), crystal:issue.openDate (missing), crystal:fin.financeCost@FY2026 (missing), crystal:fin.depreciation@FY2026 (missing), crystal:fin.pbt@FY2026 (missing), crystal:fin.epsBasic@FY2026 (missing), crystal:fin.epsDiluted@FY2026 (missing), crystal:anchor.date (missing), eaaa:issue.rhpDate (missing), eaaa:issue.anchorBidDate (missing), eaaa:issue.openDate (missing), eaaa:issue.closeDate (missing), eaaa:anchor.date (missing), fibe:issue.rhpDate (missing), fibe:issue.anchorBidDate (missing), fibe:issue.openDate (missing), fibe:issue.closeDate (wrong), fibe:anchor.date (missing), foodlink:issue.rhpDate (missing), foodlink:issue.anchorBidDate (missing), foodlink:issue.openDate (missing), foodlink:issue.closeDate (wrong), foodlink:anchor.date (missing), lalbaba:issue.rhpDate (missing), lalbaba:issue.openDate (missing), lalbaba:issue.closeDate (missing), lalbaba:fin.cfi@FY2026 (conflict), lalbaba:anchor.date (missing), mahacoal:kpi.ebitdaMargin@FY2026 (missing), mahacoal:kpi.patMargin@FY2026 (missing), mahacoal:kpi.roce@FY2026 (missing), mahacoal:val.navPerShare@FY2026 (missing), mahacoal:anchor.date (missing), matangi:issue.rhpDate (missing), matangi:issue.anchorBidDate (missing), matangi:issue.openDate (wrong), matangi:issue.closeDate (missing), matangi:fin.financeCost@FY2026 (missing), matangi:fin.depreciation@FY2026 (missing), matangi:fin.totalAssets@FY2026 (missing), matangi:fin.totalAssets@3M2026-06 (missing), matangi:fin.ltBorrowings@FY2026 (missing), matangi:fin.stBorrowings@FY2026 (missing), matangi:fin.inventories@FY2026 (missing), matangi:fin.tradeReceivables@FY2026 (missing), matangi:fin.cash@FY2026 (missing), matangi:fin.cfo@FY2024 (missing), matangi:fin.cfo@FY2025 (missing), matangi:fin.cfo@FY2026 (missing), matangi:fin.cfi@FY2026 (missing), maxwell:issue.rhpDate (missing), maxwell:issue.closeDate (missing), maxwell:val.navPerShare@FY2026 (missing), swara:issue.rhpDate (missing), swara:anchor.date (missing), tonbo:issue.rhpDate (missing), tonbo:issue.openDate (missing), tonbo:kpi.revenueGrowth@FY2026 (missing), tonbo:kpi.workingCapitalDays@FY2026 (missing), tonbo:kpi.orderBook@FY2026 (missing), tonbo:anchor.date (missing), watrana:issue.rhpDate (missing), watrana:issue.anchorBidDate (missing), watrana:fin.revenue@3M2026-06 (missing), watrana:fin.pat@3M2026-06 (missing), watrana:fin.cash@FY2026 (missing), watrana:kpi.ebitda@3M2026-06 (missing), watrana:kpi.ebitdaMargin@FY2026 (missing), watrana:kpi.patMargin@FY2026 (missing), watrana:kpi.roe@FY2026 (missing), watrana:kpi.roce@FY2026 (missing)
- `fiscal-short`: lost 4 {'missing': 4}: ajpack:val.peAtCap (missing), ajpack:val.peAtFloor (missing), maxwell:val.peAtCap (missing), maxwell:val.peAtFloor (missing)
- `fiscal-short`: gained 1: matangi:val.navPerShare@FY2026
- `offer-issue`: lost 1 {'missing': 1}: watrana:cap.postIssueShares (missing)
- `rupee-rs`: lost 2 {'missing': 2}: matangi:val.epsWeightedBasic (missing), matangi:val.epsWeightedDiluted (missing)
- `rupee-inr`: lost 12 {'missing': 8, 'conflict': 3, 'wrong': 1}: atomberg:anchor.price (missing), eaaa:anchor.price (missing), fibe:anchor.price (missing), fibe:anchor.investorCount (missing), mahacoal:anchor.shares (conflict), mahacoal:anchor.amount (wrong), mahacoal:anchor.investorCount (missing), mahacoal:anchor.mfShares (conflict), mahacoal:anchor.mfPct (conflict), matangi:val.epsWeightedBasic (missing), matangi:val.epsWeightedDiluted (missing), tonbo:anchor.price (missing)
- `rupee-backtick`: lost 16 {'missing': 11, 'conflict': 4, 'wrong': 1}: atomberg:anchor.price (missing), eaaa:anchor.price (missing), fibe:fin.pat@FY2026 (conflict), fibe:anchor.price (missing), fibe:anchor.investorCount (missing), mahacoal:anchor.shares (conflict), mahacoal:anchor.amount (wrong), mahacoal:anchor.investorCount (missing), mahacoal:anchor.mfShares (conflict), mahacoal:anchor.mfPct (conflict), matangi:val.epsWeightedBasic (missing), matangi:val.epsWeightedDiluted (missing), tonbo:anchor.price (missing), watrana:cap.postIssueShares (missing), watrana:val.epsWeightedBasic (missing), watrana:val.epsWeightedDiluted (missing)
- `rupee-backtick`: gained 1: matangi:val.navPerShare@FY2026
- `rs-rupee`: lost 6 {'missing': 6}: atomberg:issue.employeeDiscount (missing), maxwell:issue.priceBandLow (missing), maxwell:issue.priceBandHigh (missing), swara:issue.employeeDiscount (missing), watrana:issue.priceBandLow (missing), watrana:issue.priceBandHigh (missing)
- `scale-plural`: lost 1 {'conflict': 1}: tonbo:issue.ofsShares (conflict)
- `scale-lacs`: lost 9 {'missing': 9}: ajpack:issue.sizeAtCap (missing), ajpack:issue.sizeAtFloor (missing), ajpack:val.mcapAtCap (missing), ajpack:val.mcapAtFloor (missing), matangi:issue.sizeAtCap (missing), matangi:issue.sizeAtFloor (missing), matangi:val.mcapAtCap (missing), matangi:val.mcapAtFloor (missing), watrana:cap.postIssueShares (missing)
- `scale-short`: lost 36 {'missing': 31, 'wrong-flagged': 4, 'conflict': 1}: atomberg:issue.sizeAtCap (missing), atomberg:issue.sizeAtFloor (missing), atomberg:val.mcapAtCap (missing), atomberg:val.mcapAtFloor (missing), crystal:issue.sizeAtCap (missing), crystal:issue.sizeAtFloor (missing), crystal:val.mcapAtCap (missing), crystal:val.mcapAtFloor (missing), eaaa:issue.sizeAtCap (wrong-flagged), eaaa:issue.sizeAtFloor (wrong-flagged), eaaa:val.mcapAtCap (wrong-flagged), eaaa:val.mcapAtFloor (wrong-flagged), fibe:issue.sizeAtCap (missing), fibe:issue.sizeAtFloor (missing), fibe:val.mcapAtCap (missing), fibe:val.mcapAtFloor (missing), foodlink:issue.sizeAtCap (missing), foodlink:issue.sizeAtFloor (missing), foodlink:val.mcapAtCap (missing), foodlink:val.mcapAtFloor (missing), lalbaba:issue.sizeAtCap (missing), lalbaba:issue.sizeAtFloor (missing), lalbaba:val.mcapAtCap (missing), lalbaba:val.mcapAtFloor (missing), mahacoal:issue.sizeAtCap (missing), mahacoal:issue.sizeAtFloor (missing), mahacoal:val.mcapAtCap (missing), mahacoal:val.mcapAtFloor (missing), swara:issue.sizeAtCap (missing), swara:issue.sizeAtFloor (missing), swara:val.mcapAtCap (missing), swara:val.mcapAtFloor (missing), tonbo:issue.ofsShares (conflict), tonbo:issue.sizeAtCap (missing), tonbo:issue.sizeAtFloor (missing), tonbo:val.mcapAtCap (missing)
- `grouping-thousands`: lost 1 {'conflict': 1}: eaaa:cap.promoterPreShares (conflict)
- `grouping-indian`: lost 1 {'conflict': 1}: eaaa:cap.promoterPreShares (conflict)
- `slash-spaced`: lost 3 {'conflict': 1, 'missing': 2}: eaaa:issue.closeDate (conflict), maxwell:val.peAtCap (missing), maxwell:val.peAtFloor (missing)
- `ampersand`: lost 4 {'conflict': 2, 'missing': 2}: fibe:issue.brlms (conflict), maxwell:cap.promoterPreShares (missing), maxwell:cap.promoterPrePct (missing), swara:issue.brlms (conflict)
- `ampersand-and`: lost 1 {'wrong': 1}: mahacoal:issue.brlms (wrong)
- `percent-word`: lost 3 {'missing': 1, 'wrong': 2}: atomberg:val.ronwWeighted (missing), watrana:cap.promoterPreShares (wrong), watrana:cap.promoterPrePct (wrong)

## Round G's three IPOs

Answer keys by one reader each, not checked by a second, kept outside the repository (`data/gold-drafts/`). Values right as printed: 215 of 215 hand-checked values.

| Rule | What is rewritten | Cells rewritten | Kept | Lost | Of those, wrong while presented as reliable |
|---|---|---|---|---|---|
| dates-day-month-year | every date written "31 March 2026" | 4,221 | 213 of 215 | 2 | 0 |
| dates-ordinal | every date written "31st March, 2026" | 4,984 | 213 of 215 | 2 | 0 |
| dates-month-day-year | every date written "March 31, 2026" | 1,698 | 215 of 215 | 0 | 0 |
| dates-dots | every date written "31.03.2026" | 5,100 | 214 of 215 | 1 | 0 |
| dates-slashes | every date written "31/03/2026" | 5,055 | 214 of 215 | 1 | 0 |
| dates-short | every date written "31-Mar-26" | 5,113 | 201 of 215 | 14 | 2 |
| fiscal-word | every financial year written "Fiscal 2026" | 954 | 215 of 215 | 0 | 0 |
| fiscal-fy | every financial year written "FY 2026" | 1,441 | 215 of 215 | 0 | 0 |
| fiscal-range | every financial year written "FY 2025-26" | 1,601 | 215 of 215 | 0 | 0 |
| fiscal-short | every financial year written "FY26" | 1,314 | 215 of 215 | 0 | 0 |
| fiscal-financial-year | every financial year written "Financial Year 2025-26" | 1,615 | 215 of 215 | 0 | 0 |
| offer-issue | "Offer" and "Issue" exchanged (Offer Price and Issue Price, Bid/Offer and Bid/Issue) | 3,855 | 215 of 215 | 0 | 0 |
| rupee-rs | the rupee sign written "Rs." | 2,989 | 215 of 215 | 0 | 0 |
| rupee-inr | the rupee sign written "INR" | 2,989 | 212 of 215 | 3 | 0 |
| rupee-backtick | the rupee sign read as "`" (a font that prints the sign on the backtick key) | 2,989 | 212 of 215 | 3 | 0 |
| rs-rupee | "Rs." written with the rupee sign | 223 | 215 of 215 | 0 | 0 |
| scale-plural | "million", "lakhs" and "crore" in the other number ("millions", "lakh", "crores") | 2,496 | 215 of 215 | 0 | 0 |
| scale-lacs | "lakh" written "lac" | 488 | 211 of 215 | 4 | 0 |
| scale-short | "million" written "mn" and "crore" written "cr" | 2,276 | 207 of 215 | 8 | 0 |
| negatives-minus | a negative figure in brackets written with a minus sign | 1,498 | 215 of 215 | 0 | 0 |
| grouping-thousands | figures grouped in thousands (1,234,567) where they were grouped the Indian way | 464 | 215 of 215 | 0 | 0 |
| grouping-indian | figures grouped the Indian way (12,34,567) where they were grouped in thousands | 1,441 | 215 of 215 | 0 | 0 |
| labels-upper | the label of every table row in capitals | 6,318 | 215 of 215 | 0 | 0 |
| labels-title | the label of every table row With Each Word Capitalised | 3,745 | 215 of 215 | 0 | 0 |
| labels-sentence | the label of every table row in lower case after its first letter | 3,505 | 215 of 215 | 0 | 0 |
| dashes-hyphen | every dash written as a hyphen | 1,291 | 215 of 215 | 0 | 0 |
| dashes-en | the hyphen inside a word written as an en dash (Pre–Offer, Non–current) | 0 | 215 of 215 | 0 | 0 |
| dashes-nonbreaking | the hyphen inside a word written as a non-breaking hyphen (U+2011) | 0 | 215 of 215 | 0 | 0 |
| minus-sign | a negative figure in brackets written with a true minus sign (U+2212) | 1,498 | 215 of 215 | 0 | 0 |
| negatives-en-dash | a negative figure in brackets written with an en dash before it | 1,498 | 215 of 215 | 0 | 0 |
| hyphen-space | the hyphen inside a word written as a space (Pre Offer, Non current) | 1,966 | 215 of 215 | 0 | 0 |
| slash-spaced | a slash between words written with spaces (Bid / Offer, P / E) | 2,788 | 215 of 215 | 0 | 0 |
| colon-spaced | a colon written with a space before it | 5,030 | 215 of 215 | 0 | 0 |
| ampersand | "and" between two words of a heading written "&" | 3,279 | 214 of 215 | 1 | 1 |
| ampersand-and | "&" between two words written "and" | 764 | 215 of 215 | 0 | 0 |
| quotes-straight | curly quotation marks written straight | 4,285 | 215 of 215 | 0 | 0 |
| quotes-curly | straight quotation marks written curly | 431 | 215 of 215 | 0 | 0 |
| limited-ltd | "Limited" written "Ltd." | 1,554 | 215 of 215 | 0 | 0 |
| percent-word | the per cent sign after a figure written with a space before it | 10,556 | 215 of 215 | 0 | 0 |
| **all rules** | | | **8346 of 8385 (99.53%)** | **39** | **3** |

- `dates-day-month-year`: lost 2 {'missing': 2}: veritas:anchor.date (missing), mehta:anchor.date (missing)
- `dates-ordinal`: lost 2 {'missing': 2}: veritas:anchor.date (missing), mehta:anchor.date (missing)
- `dates-dots`: lost 1 {'missing': 1}: acol:val.navPerShare@FY2026 (missing)
- `dates-slashes`: lost 1 {'missing': 1}: acol:val.navPerShare@FY2026 (missing)
- `dates-short`: lost 14 {'missing': 12, 'wrong': 2}: veritas:issue.rhpDate (missing), veritas:issue.anchorBidDate (missing), veritas:issue.closeDate (missing), veritas:anchor.date (missing), acol:issue.rhpDate (missing), acol:issue.anchorBidDate (missing), acol:issue.openDate (missing), acol:issue.closeDate (wrong), acol:val.navPerShare@FY2026 (missing), mehta:issue.rhpDate (missing), mehta:issue.anchorBidDate (missing), mehta:issue.openDate (wrong), mehta:issue.closeDate (missing), mehta:anchor.date (missing)
- `rupee-inr`: lost 3 {'wrong-flagged': 2, 'missing': 1}: veritas:anchor.price (wrong-flagged), veritas:anchor.amount (wrong-flagged), mehta:anchor.price (missing)
- `rupee-backtick`: lost 3 {'wrong-flagged': 2, 'missing': 1}: veritas:anchor.price (wrong-flagged), veritas:anchor.amount (wrong-flagged), mehta:anchor.price (missing)
- `scale-lacs`: lost 4 {'missing': 4}: acol:issue.sizeAtCap (missing), acol:issue.sizeAtFloor (missing), acol:val.mcapAtCap (missing), acol:val.mcapAtFloor (missing)
- `scale-short`: lost 8 {'missing': 8}: veritas:issue.sizeAtCap (missing), veritas:issue.sizeAtFloor (missing), veritas:val.mcapAtCap (missing), veritas:val.mcapAtFloor (missing), mehta:issue.sizeAtCap (missing), mehta:issue.sizeAtFloor (missing), mehta:val.mcapAtCap (missing), mehta:val.mcapAtFloor (missing)
- `ampersand`: lost 1 {'wrong': 1}: veritas:issue.brlms (wrong)

## The four rewrites the typography rule answers, with the rule switched off

The same commit with `plainTypography` returning its input unchanged (a scratch copy, not committed), on the thirteen cases:

| Rule | What is rewritten | Cells rewritten | Kept | Lost | Of those, wrong while presented as reliable |
|---|---|---|---|---|---|
| dashes-en | the hyphen inside a word written as an en dash (Pre–Offer, Non–current) | 28407 | 928 of 959 (96.8%) | 31 | 0 |
| dashes-nonbreaking | the hyphen inside a word written as a non-breaking hyphen (U+2011) | 28407 | 926 of 959 (96.6%) | 33 | 0 |
| minus-sign | a negative figure in brackets written with a true minus sign (U+2212) | 8069 | 955 of 959 (99.6%) | 4 | 4 |
| negatives-en-dash | a negative figure in brackets written with an en dash before it | 8069 | 955 of 959 (99.6%) | 4 | 4 |
| **all rules** | | | **3764 of 3836 (98.12%)** | **72** | **8** |

With the rule on, these four rewrites lose nothing (first table).
