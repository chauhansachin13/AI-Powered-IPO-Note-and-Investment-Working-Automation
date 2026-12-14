# Policy and exposure variants (waiting for people)

VeriIPO has only read the sample policy and exposure summary that our own script wrote. The bank's
policy will be worded and numbered differently. This folder is for test files that people make by
hand, so the readers can be checked on documents nobody wrote for them.

Never send these files to a model, and never put real bank data here.

## What to make

1. **Three policy extracts**, written in Word by two different people. Each covers the seven
   mandatory checks of the problem statement (rating and outlook, market capitalisation, profit
   years, free float, bank holding, industry and group limit, stop-loss) and the issuer, annual,
   capital market exposure and IPO book limits.
   - Word them differently. For example: "not below BBB- with a Stable outlook", "minimum post-issue
     market capitalisation of Rs. 2,000 crore", "shall not exceed 1% of the post-issue paid-up
     capital", "falls by 5% from the acquisition price".
   - Number the clauses in different styles: 4.1, 4.1.2, 4(a), (iii), Para 5, Clause 7.
   - Use different figures from the sample policy, so a value read by mistake from the sample shows up.
   - Leave the age of exposure data out of one of them. (That rule is VeriIPO's own; the app should
     show it as "not in this policy".)
   - Print them, and scan each with a phone into one PDF. Make one scan poor: at an angle, in dim
     light, or slightly blurred.
2. **Two exposure summaries** (Excel), with sheet names and column headings different from the
   sample's, and their figures in crore in one and in lakh in the other.

## How to put them here

One folder per variant, for example `data/internal/variants/policy-b/`, holding:

- `policy.pdf` (the phone scan) and/or `exposure.xlsx`
- `expected.json`: copy `expected.template.json` and write down, by hand, each value as the document
  states it, with the clause as printed and the page. A person other than the writer checks each
  value against the page. Leave out a threshold the document does not state. Write
  `{ "absent": true }` for the age of exposure data when the policy has no clause on it.

## How to check them

```
npx tsx src/cli/variants.ts
```

It reads each file with the same readers as a case, and lists each value as right, wrong or not
read. A value read wrong is the failure that matters, and the run exits with 1. A value not read is
safe (its check goes to manual review and the analyst enters it with its clause), but costs time.
Fix the readers in general code until each value is read or shows manual review with the reason,
never by writing a variant's wording or figures into the code.
