// The rules of the file list on the New case screen (src/app/intake.ts): when Ingest waits, what
// the first page read by OCR may change, when the type may change again at Ingest, files listed
// twice, and the board when the file it came from is removed. The rows are made up.

import { describe, expect, it } from 'vitest';
import { afterFirstPage, asGiven, awaitingFirstPage, boardAfterRemoval, type IntakeRow, retypeAtIngest, retypeNote, withoutTwins } from '../src/app/intake';

const row = (over: Partial<IntakeRow> = {}): IntakeRow => ({ key: 'k1', name: 'Daily Herald.pdf', docType: 'OTHER', confidentiality: 'INTERNAL', ...over });

describe('the file list of a new case', () => {
  it('waits for a scanned first page only while it is to be read, and never for a file whose type is given', () => {
    expect(awaitingFirstPage([row({ firstPage: 'scanned' }), row({ firstPage: 'reading' }), row({ firstPage: 'ocr' }), row({ firstPage: 'failed' }), row()])).toBe(2);
    // the reference case's scanned advertisements come with their type: Ingest does not wait for them
    const given = asGiven(row({ firstPage: 'scanned', typeNote: 'x' }), 'PRICE_BAND_AD', 'PUBLIC');
    expect(given).toMatchObject({ docType: 'PRICE_BAND_AD', confidentiality: 'PUBLIC', typeSet: true, classSet: true });
    expect(given.firstPage).toBeUndefined();
    expect(given.typeNote).toBeUndefined();
    expect(awaitingFirstPage([given])).toBe(0);
  });

  it('takes the type the first page read by OCR gives, with its class, unless a person chose them', () => {
    const ad = afterFirstPage(row({ firstPage: 'reading' }), 'PRICE_BAND_AD');
    expect(ad).toMatchObject({ firstPage: 'ocr', docType: 'PRICE_BAND_AD', confidentiality: 'PUBLIC' });
    expect(ad.typeNote).toBe('Type from the first page, read by OCR when the file was added: Price band advertisement (the file name gave Other).');
    // a type a person chose is kept, and so is a class a person chose
    expect(afterFirstPage(row({ typeSet: true, docType: 'RHP', confidentiality: 'PUBLIC' }), 'PRICE_BAND_AD')).toMatchObject({ docType: 'RHP', firstPage: 'ocr' });
    expect(afterFirstPage(row({ classSet: true }), 'PRICE_BAND_AD')).toMatchObject({ docType: 'PRICE_BAND_AD', confidentiality: 'INTERNAL' });
    // the same type as before: nothing but the reading changes
    expect(afterFirstPage(row(), 'OTHER')).toEqual({ ...row(), firstPage: 'ocr' });
  });

  it('changes the type again at Ingest only for a row nobody typed whose first page was not read when it was added, and never from an empty page', () => {
    expect(retypeAtIngest(row(), 'THIS IS A PUBLIC ANNOUNCEMENT')).toBe(true);
    expect(retypeAtIngest(row({ firstPage: 'failed' }), 'THIS IS A PUBLIC ANNOUNCEMENT')).toBe(true);
    expect(retypeAtIngest(row({ firstPage: 'ocr', docType: 'PRICE_BAND_AD' }), 'garbled')).toBe(false);
    expect(retypeAtIngest(row({ typeSet: true }), 'THIS IS A PUBLIC ANNOUNCEMENT')).toBe(false);
    expect(retypeAtIngest(row({ firstPage: 'failed' }), '   ')).toBe(false);
  });

  it('says what a type changed at Ingest means for the class and the language model', () => {
    expect(retypeNote(row(), 'PRICE_BAND_AD', 'OTHER', 'INTERNAL', 'INTERNAL')).toBe(
      'Type set from the first page as read at the ingest: Price band advertisement (the type shown before was Other). Class kept at INTERNAL, as shown before the ingest: its pages are not sent to a language model. If it is a public document, set its class to PUBLIC and ingest it again.',
    );
    // a class a person set to PUBLIC: its pages may go to a model, whatever the new type
    expect(retypeNote(row({ classSet: true }), 'INVESTMENT_POLICY', 'OTHER', 'PUBLIC', 'PUBLIC')).toBe(
      'Type set from the first page as read at the ingest: Investment policy extract (the type shown before was Other). Class PUBLIC, as a person set it. Its pages may be sent to a language model.',
    );
    expect(retypeNote(row(), 'INVESTMENT_POLICY', 'OTHER', 'INTERNAL', 'CONFIDENTIAL')).toBe('Type set from the first page as read at the ingest: Investment policy extract (the type shown before was Other). Class CONFIDENTIAL.');
  });

  it('lists a file once, whether it is listed already or comes twice in one batch', () => {
    const listed = [row({ name: 'RHP.pdf', sha: 'aaa' })];
    const r = withoutTwins(listed, [
      { name: 'RHP copy.pdf', sha: 'aaa' },
      { name: 'Ad.pdf', sha: 'bbb' },
      { name: 'Ad (2).pdf', sha: 'bbb' },
    ]);
    expect(r.keep.map((f) => f.name)).toEqual(['Ad.pdf']);
    expect(r.twins).toEqual(['RHP copy.pdf: the same file as RHP.pdf, listed once', 'Ad (2).pdf: the same file as Ad.pdf, listed once']);
  });

  it('sets the board again from what is left when the file it came from is removed, unless a person chose it', () => {
    const sme = row({ name: 'Abridged.pdf', docType: 'ABRIDGED_PROSPECTUS', confidentiality: 'PUBLIC', board: 'SME' } as Partial<IntakeRow>);
    expect(boardAfterRemoval([sme], false, 'SME')).toEqual({ board: 'SME', from: 'Abridged.pdf' });
    expect(boardAfterRemoval([row()], false, 'SME')).toEqual({ board: 'MAINBOARD', from: null });
    expect(boardAfterRemoval([row()], true, 'SME')).toEqual({ board: 'SME', from: null });
  });
});
