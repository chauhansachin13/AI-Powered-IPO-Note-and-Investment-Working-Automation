// The type of a file from its name and its first page, and the board from a prospectus cover
// (WP13). The file names and first pages are made up; their wording follows the conventions every
// offer document follows.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ABRIDGED_MAX_PAGES, ABRIDGED_MIN_PAGES, boardFromCover, detectDocType } from '../src/engine/catalog/sources';
import { classAfterRetype, registerDocument, retypeDocument, typeFromFirstPage } from '../src/engine/ingest/registry';
import { filesIn } from '../src/cli/newCase';
import type { ParsedDocument } from '../src/engine/types';

const RHP_COVER = 'RED HERRING PROSPECTUS Dated: March 3, 2026 Please read Section 32 of the Companies Act, 2013 100% Book Built Offer (Please scan this QR code to view this Red Herring Prospectus and the Abridged Prospectus) MADE-UP WIDGETS LIMITED';
const AD = 'THURSDAY, MARCH 5, 2026 WWW.DAILYHERALD.EXAMPLE THIS ISAPUBLIC ANNOUNCEMENT FOR INFORMATION PURPOSES ONLY AND IS NOT A PROSPECTUS ANNOUNCEMENT. MADE-UP WIDGETS LIMITED PRICE BAND: ₹ 101 TO ₹ 107 PER EQUITY SHARE';
const LETTER = 'Made-Up Widgets Limited To, The Listing Department, National Stock Exchange of India Limited Sub: Allocation of equity shares to Anchor Investors Dear Sir, the Company has allocated equity shares to anchor investors';
const CORRIGENDUM = 'WWW.DAILYHERALD.EXAMPLE TENDER NOTICE for road works ... THIS IS A PUBLIC ANNOUNCEMENT FOR INFORMATION PURPOSES ONLY NOTICE TO INVESTORS - CORRIGENDUM TO THE RED HERRING PROSPECTUS DATED MARCH 3, 2026';
const ABRIDGED_COVER = 'THE RED HERRING PROSPECTUS IS NOT AN ADVERTISEMENT MADE-UP WIDGETS LIMITED DETAILS OF THE ISSUE';
const NOTE = 'Investment Committee note. The anchor investors were allocated shares; the stock exchange listing follows.';
// the first page of an abridged prospectus in SEBI's format: the identity block, the promoters, and the details of the offer with its eligibility column
const IDENTITY = 'MADE-UP WIDGETS LIMITED Corporate Identity Number: U00000XX2000PLC000000 REGISTERED AND CORPORATE OFFICE CONTACT TELEPHONE AND E-MAIL WEBSITE PERSON 12 Example Road, Example City Ms A. Example +91 00 0000 0000 www.madeupwidgets.example';
const ABRIDGED_FIRST = `${IDENTITY} OUR PROMOTERS: A. EXAMPLE AND B. EXAMPLE DETAILS OF THE OFFER TO THE PUBLIC TYPE FRESH ISSUE SIZE OFFER FOR SALE SIZE TOTAL OFFER SIZE ELIGIBILITY AND SHARE RESERVATION AMONG QIBs, NIIs AND RIIs`;

describe('the type of a file', () => {
  it('comes from its name where the name says', () => {
    expect(detectDocType('Made-Up Widgets_RHP.pdf')).toBe('RHP');
    expect(detectDocType('Made-Up Widgets Abridged Prospectus.pdf')).toBe('ABRIDGED_PROSPECTUS');
    expect(detectDocType('anchor letter.pdf')).toBe('ANCHOR_ALLOCATION');
    expect(detectDocType('PREANCHOR_PARAMETERS_MADEUP.pdf')).toBe('EXCHANGE_ISSUE_INFO');
    expect(detectDocType('Investment Policy.pdf')).toBe('INVESTMENT_POLICY');
    expect(detectDocType('CME exposure.xlsx')).toBe('EXPOSURE_SUMMARY');
    expect(detectDocType('snapshot.json')).toBe('PUBLIC_SNAPSHOT');
    expect(detectDocType('Corrigendum to RHP.pdf')).toBe('OTHER');
    expect(detectDocType('IC note on Made-Up Widgets.pdf', RHP_COVER)).toBe('PREVIOUS_NOTE');
    // a name that says nothing, with no first page, is left to a person
    expect(detectDocType('Daily Herald.pdf')).toBe('OTHER');
  });

  it('comes from the first page where the name says nothing: an advertisement named after its newspaper, a letter, a prospectus', () => {
    expect(detectDocType('Daily Herald.pdf', AD)).toBe('PRICE_BAND_AD');
    expect(detectDocType('Company Letter.pdf', LETTER)).toBe('ANCHOR_ALLOCATION');
    expect(detectDocType('Offer document.pdf', RHP_COVER, 540)).toBe('RHP');
    expect(detectDocType('Offer document.pdf', 'DRAFT RED HERRING PROSPECTUS Dated ...', 480)).toBe('DRHP');
    expect(detectDocType('Policy extract v2.pdf', 'Investment Policy')).toBe('INVESTMENT_POLICY');
    expect(detectDocType('NSE circular.pdf', 'Security Parameters (Pre-Anchor)')).toBe('EXCHANGE_ISSUE_INFO');
  });

  it('reads a prospectus cover by its title first: a red herring prospectus names the abridged prospectus on its cover', () => {
    expect(detectDocType('Cover.pdf', RHP_COVER, 540)).toBe('RHP');
    expect(detectDocType('Cover.pdf', 'ABRIDGED PROSPECTUS This is an abridged prospectus containing the salient features of the Red Herring Prospectus', 12)).toBe('ABRIDGED_PROSPECTUS');
  });

  it('takes a short prospectus for the abridged one, when the name or the cover does not say', () => {
    expect(detectDocType('Made-Up Widgets Prospectus.pdf', '', 14)).toBe('ABRIDGED_PROSPECTUS');
    expect(detectDocType('Made-Up Widgets Prospectus.pdf', '', 520)).toBe('RHP');
    expect(detectDocType('Made-Up Widgets Prospectus.pdf')).toBe('RHP');
    expect(detectDocType('Issue summary.pdf', ABRIDGED_COVER, ABRIDGED_MAX_PAGES - 1)).toBe('ABRIDGED_PROSPECTUS');
    expect(detectDocType('Issue summary.pdf', ABRIDGED_COVER, ABRIDGED_MAX_PAGES + 300)).toBe('RHP');
    // a file named a red herring prospectus stays one, whatever its length
    expect(detectDocType('Made-Up Widgets_RHP.pdf', '', 14)).toBe('RHP');
  });

  it('takes a short file whose first page is in SEBI format for the abridged prospectus, which need not print its title there', () => {
    expect(detectDocType('document.pdf', ABRIDGED_FIRST, 12)).toBe('ABRIDGED_PROSPECTUS');
    // an issuer with no identifiable promoter says so in the same place
    expect(detectDocType('document.pdf', ABRIDGED_FIRST.replace('OUR PROMOTERS: A. EXAMPLE AND B. EXAMPLE', 'OUR COMPANY DOES NOT HAVE AN IDENTIFIABLE PROMOTER.'), 12)).toBe('ABRIDGED_PROSPECTUS');
    // too few pages to be one, hundreds of pages with no title, or no page count: left to a person
    expect(detectDocType('document.pdf', ABRIDGED_FIRST, ABRIDGED_MIN_PAGES - 1)).toBe('OTHER');
    expect(detectDocType('document.pdf', ABRIDGED_FIRST, 540)).toBe('OTHER');
    expect(detectDocType('document.pdf', ABRIDGED_FIRST)).toBe('OTHER');
    // the identity block alone, as on a cover that repeats the company's details, is not enough
    expect(detectDocType('document.pdf', `${IDENTITY} Our Company was incorporated as a private limited company under the Companies Act, 2013`, 50)).toBe('OTHER');
    // a letterhead with the identity number, the office and the website, but no contact person
    expect(detectDocType('document.pdf', 'MADE-UP WIDGETS LIMITED CIN: U00000XX2000PLC000000 Registered Office: 12 Example Road Website: www.madeupwidgets.example Date: 3 March 2026 Our promoters ... eligibility', 6)).toBe('OTHER');
    // the block far down the page, as in a document that quotes it, is not at the head
    expect(detectDocType('document.pdf', `${'Notes to the accounts for the year. '.repeat(30)}${ABRIDGED_FIRST}`, 12)).toBe('OTHER');
    // an advertisement that carries the block is still read as one
    expect(detectDocType('document.pdf', `${ABRIDGED_FIRST} ${AD}`, 4)).toBe('PRICE_BAND_AD');
  });

  it('leaves the General Information Document and the bid cum application forms to a person, by name or by first page', () => {
    // by name, also where the first page would be taken for something else: a form repeats the
    // issuer's identity block, its promoters and the offer's details
    for (const name of ['Made-Up Widgets Resident Form.pdf', 'MADEUP_NRI_Form.pdf', 'MADE-UP WIDGETS LIMITED - EMPLOYEE FORM.pdf', 'Made-Up Widgets_GID.pdf', 'GID_MadeUp_final.pdf', '123_Made-Up Widgets_GID_R2.pdf'])
      expect(detectDocType(name, ABRIDGED_FIRST, 8)).toBe('OTHER');
    expect(detectDocType('document.pdf', ABRIDGED_FIRST, 8)).toBe('ABRIDGED_PROSPECTUS');
    // and not by its first page alone when it is as short as a form
    expect(detectDocType('document.pdf', ABRIDGED_FIRST, 5)).toBe('OTHER');
    // a file name with these letters inside a word is not one
    expect(detectDocType('Platform note.pdf')).toBe('PREVIOUS_NOTE');
    const FORM = 'COMMON MADE-UP WIDGETS LIMITED - INITIAL PUBLIC OFFER - R FOR RESIDENT INDIAN INVESTORS, INCLUDING RESIDENT QIBs, NON- BID CUM Registered Office: 12 Example Road; Contact Person: Ms A. Example; Website: www.madeupwidgets.example; CIN U00000XX2000PLC000000 APPLICATION FORM Our promoters ... eligibility (Please scan this QR Code to view the RHP, the Abridged Prospectus and the General Information Document)';
    expect(detectDocType('document.pdf', FORM, 4)).toBe('OTHER');
    expect(detectDocType('document.pdf', 'GENERAL INFORMATION DOCUMENT FOR INVESTING IN PUBLIC ISSUES This General Information Document highlights the key rules', 48)).toBe('OTHER');
  });

  it('takes a letter to an exchange only by the marks of a letter at the head of its page', () => {
    // an abridged prospectus that speaks of the allocation to anchor investors, the exchange, the
    // attention of investors and the sub-syndicate is still an abridged prospectus
    const ABRIDGED_ANCHOR = `${ABRIDGED_FIRST} Specific attention of the investors is invited to the risk factors. Sub-Syndicate Members. Shares available for allocation to Anchor Investors on National Stock Exchange of India Limited`;
    expect(detectDocType('document.pdf', ABRIDGED_ANCHOR, 12)).toBe('ABRIDGED_PROSPECTUS');
    // a prospectus cover with a date line above its title, and the same words
    const COVER_ANCHOR = 'Dated: March 3, 2026 RED HERRING PROSPECTUS Please read Section 32 of the Companies Act, 2013. Allocation to Anchor Investors; Sub-Syndicate Members; to be listed on BSE Limited and National Stock Exchange of India Limited';
    expect(detectDocType('document.pdf', COVER_ANCHOR, 540)).toBe('RHP');
    // the letter itself, and the same letter quoted far down another page
    expect(detectDocType('document.pdf', LETTER, 2)).toBe('ANCHOR_ALLOCATION');
    expect(detectDocType('document.pdf', `${'Notes to the accounts for the year. '.repeat(40)}${LETTER}`, 2)).toBe('OTHER');
  });

  it('reads the advertisement disclaimer through a letter misread by OCR', () => {
    expect(detectDocType('Daily Herald.pdf', AD.replace('ANNOUNCEMENT', 'ANNOUNCERNENT'), 2)).toBe('PRICE_BAND_AD');
  });

  it('reads past a QR code line on a cover, which names other documents', () => {
    // a QR line with no closing bracket does not take the rest of the page with it
    const OPEN = `SCAN THIS QR CODE TO VIEW THE RHP ${'MADE-UP WIDGETS LIMITED. '.repeat(8)}ABRIDGED PROSPECTUS OF THE OFFER`;
    expect(detectDocType('document.pdf', OPEN, 12)).toBe('ABRIDGED_PROSPECTUS');
    const COVER = '(Please scan this QR code to view RHP and Abridged Prospectus) MADE-UP WIDGETS LIMITED Corporate Identification Number: U00000XX2000PLC000000 Our Company was incorporated as a private limited company';
    expect(detectDocType('document.pdf', COVER, 50)).toBe('OTHER');
    // the abridged prospectus that prints its own title is still found
    expect(detectDocType('document.pdf', `ABRIDGED PROSPECTUS ${COVER}`, 12)).toBe('ABRIDGED_PROSPECTUS');
  });

  it('leaves a corrigendum in a newspaper, and a bank note about anchor investors, to a person', () => {
    expect(detectDocType('Annexure.pdf', CORRIGENDUM)).toBe('OTHER');
    expect(detectDocType('Committee papers.pdf', NOTE)).toBe('OTHER');
    expect(detectDocType('Committee papers.pdf', `${NOTE} Shares are to be listed on National Stock Exchange of India Limited.`)).toBe('OTHER');
  });

  it('comes from the first page of a read document, under a new id when it changes', async () => {
    const doc = await registerDocument({ fileName: 'Daily Herald.pdf', bytes: new Uint8Array([1, 2, 3]), ingestedBy: 'u' });
    expect(doc).toMatchObject({ docType: 'OTHER', confidentiality: 'INTERNAL' });
    const parsed = { docId: doc.docId, pages: [{ pageNo: 1, text: AD }], printedPageIndex: {}, sections: [], warnings: [] } as unknown as ParsedDocument;
    const t = typeFromFirstPage({ ...doc, pageCount: 1 }, parsed);
    expect(t).toBe('PRICE_BAND_AD');
    const ad = retypeDocument(doc, t);
    // the class shown before the ingest (internal) is not opened: only a person classes it public
    expect(ad).toMatchObject({ docType: 'PRICE_BAND_AD', confidentiality: 'INTERNAL', title: 'Price band advertisement - Daily Herald.pdf', checksumSha256: doc.checksumSha256 });
    expect(ad.docId).toBe(`price-band-ad-${doc.checksumSha256.slice(0, 10)}`);
    expect(ad.hierarchyRank).not.toBe(doc.hierarchyRank);
    // a class or title a person set is kept
    expect(retypeDocument({ ...doc, title: 'Daily Herald, 5 March' }, t, { confidentiality: true })).toMatchObject({ confidentiality: 'INTERNAL', title: 'Daily Herald, 5 March' });
    // a type that closes the class further does close it: a scanned policy extract
    expect(retypeDocument(doc, 'INVESTMENT_POLICY')).toMatchObject({ docType: 'INVESTMENT_POLICY', confidentiality: 'CONFIDENTIAL' });
  });

  it('never opens a class when the type changes after the document is read', () => {
    expect(classAfterRetype('INTERNAL', 'PRICE_BAND_AD')).toBe('INTERNAL');
    expect(classAfterRetype('INTERNAL', 'ANCHOR_ALLOCATION')).toBe('INTERNAL');
    expect(classAfterRetype('PUBLIC', 'ANCHOR_ALLOCATION')).toBe('PUBLIC');
    expect(classAfterRetype('INTERNAL', 'INVESTMENT_POLICY')).toBe('CONFIDENTIAL');
    expect(classAfterRetype('INTERNAL', 'EXPOSURE_SUMMARY')).toBe('RESTRICTED');
    expect(classAfterRetype('RESTRICTED', 'RHP')).toBe('RESTRICTED');
  });
});

describe('the board from a prospectus cover', () => {
  it('is SME where the cover names an SME platform or Chapter IX of the ICDR Regulations, else not set', () => {
    expect(boardFromCover(`${RHP_COVER} The Equity Shares are proposed to be listed on the Emerge Platform of National Stock Exchange of India Limited ("NSE Emerge")`)).toBe('SME');
    expect(boardFromCover('proposed to be listed on the SME Platform of BSE Limited ("BSE SME")')).toBe('SME');
    expect(boardFromCover('in terms of Chapter IX of the SEBI (ICDR) Regulations')).toBe('SME');
    expect(boardFromCover(`${RHP_COVER} proposed to be listed on BSE and NSE`)).toBe(null);
    expect(boardFromCover('')).toBe(null);
  });
});

describe('the files of a folder', () => {
  it('are the PDF, XLSX and JSON files in it and its subfolders, in name order, leaving hidden and empty files out', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veriipo-folder-'));
    try {
      fs.mkdirSync(path.join(dir, 'ads'));
      fs.mkdirSync(path.join(dir, '.hidden'));
      for (const [f, body] of [['b_RHP.pdf', 'x'], ['a.xlsx', 'x'], ['ads/Daily Herald.pdf', 'x'], ['notes.txt', 'x'], ['.DS_Store', 'x'], ['empty.pdf', ''], ['.hidden/c.pdf', 'x'], ['s.json', '{}']])
        fs.writeFileSync(path.join(dir, f), body);
      expect(filesIn(dir).map((f) => path.relative(dir, f))).toEqual(['a.xlsx', path.join('ads', 'Daily Herald.pdf'), 'b_RHP.pdf', 's.json']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the first page of a scanned file, when the file is added', () => {
  // A one-page PDF with no text layer, or with the given text layer; the OCR reads an advertisement.
  async function withPlatform(layer: string, run: (ocrCalls: { n: number }) => Promise<void>) {
    const { setPlatform } = await import('../src/engine/platform');
    const calls = { n: 0 };
    const words = AD.split(' ');
    setPlatform({
      pdfjs: {
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: 3,
            getPage: async () => ({
              getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
              getTextContent: async () => ({ items: layer ? [{ str: layer, transform: [10, 0, 0, 10, 50, 700], width: 500, height: 10 }] : [] }),
            }),
            destroy: async () => {},
          }),
        }),
      },
      renderPage: async () => ({ image: new Uint8Array(4), width: 2600, height: 3467 }),
      ocr: async () => {
        calls.n++;
        return { width: 2600, height: 3467, confidence: 88, text: AD, lines: [{ text: AD, conf: 88, x0: 100, y0: 100, x1: 2500, y1: 140, words: words.map((w, i) => ({ text: w, conf: 88, x0: 100 + i * 60, y0: 100, x1: 150 + i * 60, y1: 140 })) }] };
      },
    } as never);
    await run(calls);
  }

  it('is read by OCR only when asked, and then gives the type its text shows', async () => {
    const { firstPageOf } = await import('../src/engine/pdf/load');
    await withPlatform('', async (calls) => {
      const plain = await firstPageOf(new Uint8Array(8));
      expect(plain).toEqual({ pageCount: 3, text: '', read: 'none' });
      expect(calls.n).toBe(0);
      const read = await firstPageOf(new Uint8Array(8), { ocr: true });
      expect(read.read).toBe('ocr');
      expect(calls.n).toBe(1);
      expect(detectDocType('Daily Herald.pdf', read.text, read.pageCount)).toBe('PRICE_BAND_AD');
    });
  });

  it('is not read by OCR when it has a text layer', async () => {
    const { firstPageOf } = await import('../src/engine/pdf/load');
    await withPlatform(LETTER, async (calls) => {
      const r = await firstPageOf(new Uint8Array(8), { ocr: true });
      expect(r.read).toBe('text');
      expect(calls.n).toBe(0);
      expect(detectDocType('Company Letter.pdf', r.text, r.pageCount)).toBe('ANCHOR_ALLOCATION');
    });
  });
});
