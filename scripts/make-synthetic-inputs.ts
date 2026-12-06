// Builds the two internal inputs that the reference case needs but that are not public:
//   1. a redacted Investment Policy extract, rendered as a scanned (image-only) PDF so the
//      pipeline has to OCR it, and
//   2. a capital market exposure (CME) and IPO-limit summary workbook.
// Both are SYNTHETIC SAMPLES made for demonstration. They are not any bank's actual policy or
// data. The thresholds of the seven mandatory checks follow the problem statement; the issuer,
// annual, CME and book limits and every exposure figure are invented for the demo.
//
// Usage: npx tsx scripts/make-synthetic-inputs.ts

import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument } from 'pdf-lib';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data', 'internal', 'tonbo');

// ---------------------------------------------------------------------------
// Policy text. {R:...} marks a redaction (drawn as a black bar).
// ---------------------------------------------------------------------------

type Block = { kind: 'title' | 'h' | 'p' | 'small' | 'table'; text?: string; rows?: string[][]; widths?: number[] };

const FOOT = 'Investment Policy v4.2 | CONFIDENTIAL - redacted extract | SYNTHETIC SAMPLE';

const PAGES: Block[][] = [
  [
    { kind: 'small', text: 'SYNTHETIC SAMPLE PREPARED FOR DEMONSTRATION. NOT AN ACTUAL BANK POLICY.' },
    { kind: 'title', text: '{R:Bank name withheld}' },
    { kind: 'title', text: 'INVESTMENT POLICY' },
    { kind: 'h', text: 'Treasury and Capital Markets - Equity investments through Initial Public Offers' },
    { kind: 'p', text: 'Policy version: 4.2' },
    { kind: 'p', text: 'Effective date: 01-Apr-2026' },
    { kind: 'p', text: 'Approved by: Board of Directors, meeting reference {R:000000000}' },
    { kind: 'p', text: 'Policy owner: Treasury - Debt Capital Markets (DCM) desk' },
    { kind: 'p', text: 'Classification: CONFIDENTIAL. This is a redacted extract of the sections that apply to IPO investments.' },
    { kind: 'h', text: 'Document control' },
    {
      kind: 'table',
      widths: [0.16, 0.24, 0.6],
      rows: [
        ['Version', 'Effective', 'Change'],
        ['4.0', '01-Apr-2024', 'Policy restated for IPO investments'],
        ['4.1', '01-Apr-2025', 'Stop-loss control added; annual limit revised'],
        ['4.2', '01-Apr-2026', 'Free float and holding limit clarified; tool use clause added'],
      ],
    },
    { kind: 'h', text: 'Contents' },
    { kind: 'p', text: '1. Purpose  2. Scope  3. Definitions  4. Eligibility criteria  5. Exposure limits  6. Risk controls  7. Governance  Annex A. Rating scale' },
  ],
  [
    { kind: 'h', text: '1. PURPOSE' },
    { kind: 'p', text: '1.1 This policy sets the eligibility criteria, exposure limits and risk controls that apply when the Bank invests in equity shares offered in an initial public offer (IPO).' },
    { kind: 'p', text: '1.2 The policy supports a consistent appraisal of each proposal by the DCM desk and its approval by the Investment Committee (IC).' },
    { kind: 'h', text: '2. SCOPE' },
    { kind: 'p', text: '2.1 The policy applies to investments in Mainboard and SME IPOs made through the qualified institutional buyer (QIB) or anchor investor category.' },
    { kind: 'p', text: '2.2 Investments held in the trading book are subject in addition to the market risk limits of the Bank. {R:Clause reference withheld}' },
    { kind: 'h', text: '3. DEFINITIONS' },
    { kind: 'p', text: '3.1 "Post-issue market capitalisation" means the number of equity shares outstanding after the offer multiplied by the cap of the price band.' },
    { kind: 'p', text: '3.2 "Free float" means the percentage of the post-issue equity share capital held by the public, that is, excluding shares held by the promoter and promoter group and by employee trusts.' },
    { kind: 'p', text: '3.3 "Acquisition price" means the price per share at which shares are allotted to the Bank.' },
    { kind: 'p', text: '3.4 "Net worth" means the net worth of the Bank as per its latest audited balance sheet.' },
    { kind: 'p', text: '3.5 "Capital market exposure" (CME) has the meaning given to it in the applicable directions of the Reserve Bank of India.' },
    { kind: 'p', text: '3.6 "Industry" follows the industry classification maintained by Treasury Mid Office. "Group" means a business group as identified by the Credit department; issuers with individual promoters and no group are not aggregated.' },
  ],
  [
    { kind: 'h', text: '4. ELIGIBILITY CRITERIA FOR IPO INVESTMENT' },
    { kind: 'p', text: 'An IPO is eligible for investment only if all of the criteria below are met. The DCM desk shall verify each criterion from the offer document and record the source.' },
    { kind: 'p', text: '4.1 Credit rating: The issuer shall have a long-term credit rating of BBB- or above with a Stable or better outlook from a SEBI-registered credit rating agency.' },
    { kind: 'p', text: '4.2 Size: The post-issue market capitalisation at the cap price shall be at least Rs. 2,000 crore.' },
    { kind: 'p', text: '4.3 Profitability: The issuer shall have reported a net profit after tax in each of the three financial years preceding the offer, on a restated consolidated basis.' },
    { kind: 'p', text: '4.4 Free float: The post-issue free float shall be at least 10% of the post-issue equity share capital.' },
    { kind: 'p', text: '4.5 Holding limit: The holding of the Bank in the issuer after allotment, including any existing holding, shall be less than 1% of the post-issue paid-up equity share capital.' },
    { kind: 'p', text: '4.6 Where a criterion cannot be verified from the documents, the proposal shall be placed before the IC as an exception with the reasons.' },
  ],
  [
    { kind: 'h', text: '5. EXPOSURE LIMITS' },
    { kind: 'p', text: '5.1 Industry and group concentration: The aggregate IPO investment of the Bank in any one industry, and in any one business group, shall not exceed Rs. 50 crore.' },
    { kind: 'p', text: '5.2 Single issuer: The investment in a single IPO shall not exceed Rs. 25 crore.' },
    { kind: 'p', text: '5.3 Annual limit: Aggregate IPO investments made during a financial year shall not exceed Rs. 300 crore.' },
    { kind: 'p', text: '5.4 Capital market exposure: Direct capital market exposure shall not exceed 20% of net worth and aggregate capital market exposure shall not exceed 40% of net worth.' },
    { kind: 'p', text: '5.5 IPO book: The outstanding book of IPO investments held shall not exceed Rs. 500 crore.' },
    { kind: 'p', text: '5.6 Utilisation of each limit shall be computed on the latest exposure summary of Treasury Mid Office, which shall not be older than 45 days on the date of the proposal.' },
  ],
  [
    { kind: 'h', text: '6. RISK CONTROLS' },
    { kind: 'p', text: '6.1 Stop-loss: A stop-loss trigger of 5% below the acquisition price shall apply to every IPO holding. Mid Office shall monitor the closing price daily from the listing date and report any trigger to the Head of Treasury on the same day.' },
    { kind: 'p', text: '6.2 Listing-day review: The DCM desk shall review each holding on the listing day and record the decision to hold or exit.' },
    { kind: 'h', text: '7. GOVERNANCE' },
    { kind: 'p', text: '7.1 Approval: Every IPO investment requires the approval of the IC on the basis of an IC note prepared by the DCM desk and reviewed by the Head of DCM.' },
    { kind: 'p', text: '7.2 Use of analytical tools: Tools that extract data, perform calculations or draft notes are advisory only. They shall not make or execute any investment decision. Every figure used in an IC note shall be traceable to its source.' },
    { kind: 'p', text: '7.3 Records: The IC note, the working, the exceptions and their resolution shall be retained for eight years. {R:Retention schedule reference withheld}' },
  ],
  [
    { kind: 'h', text: 'ANNEX A - LONG-TERM RATING SCALE' },
    { kind: 'p', text: 'Ratings are ranked from highest to lowest as follows. Ratings of BBB- and above are investment grade.' },
    {
      kind: 'table',
      widths: [0.2, 0.8],
      rows: [
        ['Rank', 'Rating'],
        ['1 - 3', 'AAA, AA+, AA'],
        ['4 - 6', 'AA-, A+, A'],
        ['7 - 9', 'A-, BBB+, BBB'],
        ['10', 'BBB- (lowest investment grade)'],
        ['11 and below', 'BB+, BB, BB-, B, C, D (not eligible)'],
      ],
    },
    { kind: 'p', text: 'Outlook: Positive and Stable outlooks meet clause 4.1. A Negative outlook, or a rating placed on watch with negative implications, does not meet clause 4.1. A Developing outlook requires IC review.' },
  ],
];

// ---------------------------------------------------------------------------
// Rendering: A4 at 150 dpi, scanned look (off-white paper, speckle, slight skew), JPEG.
// ---------------------------------------------------------------------------

const W = 1240;
const H = 1754;
const MARGIN = 130;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function renderPage(blocks: Block[], pageNo: number, total: number): Buffer {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const rand = rng(1000 + pageNo);
  ctx.fillStyle = '#f6f5f0';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(((pageNo % 2 ? 1 : -1) * 0.32 * Math.PI) / 180);
  ctx.translate(-W / 2, -H / 2);
  ctx.fillStyle = '#1c1c1c';
  ctx.textBaseline = 'alphabetic';
  let y = MARGIN;
  const maxW = W - 2 * MARGIN;

  const drawRich = (text: string, x: number, yy: number, font: string) => {
    // splits {R:...} redactions out and draws them as black bars
    ctx.font = font;
    let cx = x;
    const parts = text.split(/(\{R:[^}]*\})/);
    for (const part of parts) {
      if (!part) continue;
      const red = /^\{R:(.*)\}$/.exec(part);
      if (red) {
        const w = ctx.measureText(red[1]).width;
        ctx.fillStyle = '#0b0b0b';
        ctx.fillRect(cx, yy - 22, w, 28);
        ctx.fillStyle = '#1c1c1c';
        cx += w + 6;
      } else {
        ctx.fillText(part, cx, yy);
        cx += ctx.measureText(part).width;
      }
    }
  };

  const wrap = (text: string, font: string, width: number): string[] => {
    ctx.font = font;
    const tokens = text.match(/\{R:[^}]*\}|\S+/g) ?? [];
    const lines: string[] = [];
    let cur = '';
    for (const t of tokens) {
      const trial = cur ? `${cur} ${t}` : t;
      const measured = ctx.measureText(trial.replace(/\{R:([^}]*)\}/g, '$1')).width;
      if (measured > width && cur) {
        lines.push(cur);
        cur = t;
      } else cur = trial;
    }
    if (cur) lines.push(cur);
    return lines;
  };

  for (const b of blocks) {
    if (b.kind === 'table' && b.rows && b.widths) {
      const font = '23px "Times New Roman"';
      const rowH = 40;
      ctx.strokeStyle = '#333333';
      ctx.lineWidth = 1.4;
      for (let r = 0; r < b.rows.length; r++) {
        let x = MARGIN;
        const f = r === 0 ? 'bold 23px "Times New Roman"' : font;
        for (let c = 0; c < b.rows[r].length; c++) {
          const cw = b.widths[c] * maxW;
          ctx.strokeRect(x, y, cw, rowH);
          drawRich(b.rows[r][c], x + 10, y + 28, f);
          x += cw;
        }
        y += rowH;
      }
      y += 26;
      continue;
    }
    const font =
      b.kind === 'title' ? 'bold 40px "Times New Roman"' : b.kind === 'h' ? 'bold 27px "Times New Roman"' : b.kind === 'small' ? 'italic 19px "Times New Roman"' : '24px "Times New Roman"';
    const lh = b.kind === 'title' ? 58 : b.kind === 'h' ? 40 : b.kind === 'small' ? 30 : 36;
    if (b.kind === 'h') y += 14;
    for (const line of wrap(b.text ?? '', font, maxW)) {
      y += lh;
      drawRich(line, MARGIN, y, font);
    }
    y += b.kind === 'p' ? 16 : 10;
  }
  ctx.font = 'italic 18px "Times New Roman"';
  ctx.fillText(`${FOOT} | Page ${pageNo} of ${total}`, MARGIN, H - 80);
  ctx.restore();

  // speckle and a faint scan streak
  for (let i = 0; i < 2600; i++) {
    const gray = 120 + Math.floor(rand() * 100);
    ctx.fillStyle = `rgba(${gray},${gray},${gray},${0.25 + rand() * 0.35})`;
    ctx.fillRect(rand() * W, rand() * H, 1 + rand() * 1.6, 1 + rand() * 1.6);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.035)';
  ctx.fillRect(W * (0.2 + rand() * 0.6), 0, 3, H);
  return canvas.toBuffer('image/jpeg', 72);
}

async function makePolicyPdf(file: string) {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Investment Policy v4.2 (redacted extract) - SYNTHETIC SAMPLE');
  pdf.setAuthor('Synthetic sample for demonstration');
  pdf.setCreator('Scanner');
  pdf.setProducer('Scanned image PDF');
  pdf.setCreationDate(new Date('2026-04-01T10:00:00+05:30'));
  pdf.setModificationDate(new Date('2026-04-01T10:00:00+05:30'));
  for (let i = 0; i < PAGES.length; i++) {
    const jpg = await pdf.embedJpg(renderPage(PAGES[i], i + 1, PAGES.length));
    const page = pdf.addPage([595.28, 841.89]);
    page.drawImage(jpg, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  fs.writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------------------
// Exposure workbook
// ---------------------------------------------------------------------------

async function makeExposureXlsx(file: string) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Treasury Mid Office (synthetic sample)';
  wb.created = new Date('2026-10-03T18:00:00+05:30');
  wb.modified = new Date('2026-10-03T18:00:00+05:30');
  const note = 'SYNTHETIC SAMPLE FOR DEMONSTRATION - not actual bank data';

  const s1 = wb.addWorksheet('CME Summary');
  s1.columns = [{ width: 62 }, { width: 20 }, { width: 46 }];
  s1.addRow(['Capital market exposure and IPO limit utilisation']).font = { bold: true, size: 13 };
  s1.addRow(['As on', '30-Sep-2026']);
  s1.addRow(['Prepared by', 'Treasury Mid Office']);
  s1.addRow([note]).font = { italic: true, color: { argb: 'FF9C2A00' } };
  s1.addRow([]);
  s1.addRow(['Item', 'Amount (Rs. crore)', 'Basis']).font = { bold: true };
  const items: [string, number, string][] = [
    ['Net worth (audited, 31-Mar-2026)', 16000, 'Audited balance sheet'],
    ['Direct capital market exposure', 1140, 'RBI CME return, direct component'],
    ['Aggregate capital market exposure (direct and indirect)', 2350, 'RBI CME return, total'],
    ['IPO investments made in FY 2026-27 (year to date)', 186.5, 'Allotments 01-Apr-2026 to 30-Sep-2026'],
    ['IPO investments outstanding (held)', 142.3, 'Book value of IPO holdings'],
  ];
  for (const r of items) {
    const row = s1.addRow(r);
    row.getCell(2).numFmt = '#,##0.00';
  }

  const s2 = wb.addWorksheet('Industry and Group');
  s2.columns = [{ width: 44 }, { width: 26 }, { width: 18 }];
  s2.addRow(['Outstanding IPO investment by industry']).font = { bold: true, size: 13 };
  s2.addRow(['As on', '30-Sep-2026']);
  s2.addRow([note]).font = { italic: true, color: { argb: 'FF9C2A00' } };
  s2.addRow([]);
  s2.addRow(['Industry', 'Outstanding (Rs. crore)', 'Holdings']).font = { bold: true };
  const ind: [string, number, number][] = [
    ['Aerospace & Defence', 32, 2],
    ['Banking & Financial Services', 18.5, 2],
    ['Capital Goods', 27.4, 3],
    ['Chemicals', 16, 1],
    ['Consumer Products', 21.1, 2],
    ['Healthcare', 15.3, 1],
    ['IT Services', 12, 1],
  ];
  for (const r of ind) s2.addRow(r).getCell(2).numFmt = '#,##0.00';
  s2.addRow([]);
  s2.addRow(['Outstanding IPO investment by business group']).font = { bold: true, size: 13 };
  s2.addRow(['Business group', 'Outstanding (Rs. crore)', 'Holdings']).font = { bold: true };
  const grp: [string, number, number][] = [
    ['Group A (name withheld)', 22, 2],
    ['Group B (name withheld)', 14, 1],
  ];
  for (const r of grp) s2.addRow(r).getCell(2).numFmt = '#,##0.00';
  s2.addRow(['Issuers with individual promoters and no business group are not aggregated (policy clause 3.6).']).font = { italic: true };

  const s3 = wb.addWorksheet('Issuer Holdings');
  s3.columns = [{ width: 44 }, { width: 18 }, { width: 22 }];
  s3.addRow(['Current holdings in listed and proposed issuers']).font = { bold: true, size: 13 };
  s3.addRow(['As on', '30-Sep-2026']);
  s3.addRow([note]).font = { italic: true, color: { argb: 'FF9C2A00' } };
  s3.addRow([]);
  s3.addRow(['Issuer', 'Shares held', 'Book value (Rs. crore)']).font = { bold: true };
  const iss: [string, number, number][] = [
    ['Tonbo Imaging India Limited', 0, 0],
    ['Issuer P (name withheld)', 412000, 18.2],
    ['Issuer Q (name withheld)', 265500, 13.8],
  ];
  for (const r of iss) {
    const row = s3.addRow(r);
    row.getCell(2).numFmt = '#,##0';
    row.getCell(3).numFmt = '#,##0.00';
  }
  // The zip container stamps every entry with the time it was written, which would give the file
  // a new checksum (and so a new document id) on every run. Fixed entry times make the same input
  // always produce the same bytes.
  const zip = await JSZip.loadAsync(await wb.xlsx.writeBuffer());
  const stamp = new Date(Date.UTC(2026, 11, 4, 18, 30, 16));
  for (const entry of Object.values(zip.files)) entry.date = stamp;
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const pol = path.join(OUT, 'Investment_Policy_v4.2_redacted_SYNTHETIC.pdf');
  const exp = path.join(OUT, 'CME_IPO_Exposure_Summary_30Sep2026_SYNTHETIC.xlsx');
  await makePolicyPdf(pol);
  await makeExposureXlsx(exp);
  console.log('wrote', path.relative(ROOT, pol), fs.statSync(pol).size, 'bytes');
  console.log('wrote', path.relative(ROOT, exp), fs.statSync(exp).size, 'bytes');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
