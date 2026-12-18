// A new case opened from the zip archives the exchanges publish (WP13): the readable files are
// taken out, everything else is named with the reason, and the sizes an archive declares bound
// what is expanded. The archives here are made in the test.

import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { quietlyLeftOut, unpackZip, ZIP_LIMITS } from '../src/engine/ingest/archive';

const bytes = (s: string) => new TextEncoder().encode(s);
const PDF = bytes('%PDF-1.4 made-up prospectus');

describe('a zip archive of case files', () => {
  it('gives its PDF, JSON and XLSX files in name order, by their own names, and names what it leaves out', () => {
    const zip = zipSync({
      'RHP_MADEUP/': {},
      'RHP_MADEUP/Made-Up Widgets_RHP.pdf': PDF,
      'RHP_MADEUP/Made-Up Widgets_GID.pdf': PDF,
      'RHP_MADEUP/readme.txt': bytes('notes'),
      'RHP_MADEUP/snapshot.json': bytes('{}'),
      'RHP_MADEUP/inner.zip': zipSync({ 'a.pdf': PDF }),
      'RHP_MADEUP/empty.pdf': new Uint8Array(0),
      '__MACOSX/RHP_MADEUP/._Made-Up Widgets_RHP.pdf': PDF,
      'RHP_MADEUP/.DS_Store': bytes('x'),
    });
    const r = unpackZip(zip);
    expect(r.files.map((f) => f.name)).toEqual(['Made-Up Widgets_GID.pdf', 'Made-Up Widgets_RHP.pdf', 'snapshot.json']);
    expect(r.files[1].path).toBe('RHP_MADEUP/Made-Up Widgets_RHP.pdf');
    expect(new TextDecoder().decode(r.files[1].bytes)).toBe('%PDF-1.4 made-up prospectus');
    // folders, the Mac's resource forks and hidden files go without a word; the rest are named
    expect(r.skipped).toHaveLength(3);
    expect(r.skipped.find((s) => s.startsWith('RHP_MADEUP/readme.txt'))).toMatch(/only PDF, JSON and XLSX/);
    expect(r.skipped.find((s) => s.startsWith('RHP_MADEUP/inner.zip'))).toMatch(/archive inside the archive/);
    expect(r.skipped.find((s) => s.startsWith('RHP_MADEUP/empty.pdf'))).toMatch(/empty/);
  });

  it('stops at the number of files and the size the limits allow, from the sizes the archive declares', () => {
    // stored, so that each file's two sizes are its length
    const zip = zipSync({ 'a.pdf': PDF, 'b.pdf': PDF, 'c.pdf': PDF }, { level: 0 });
    const byCount = unpackZip(zip, { files: 2, bytes: ZIP_LIMITS.bytes });
    expect(byCount.files.map((f) => f.name)).toEqual(['a.pdf', 'b.pdf']);
    expect(byCount.skipped).toHaveLength(1);
    expect(byCount.skipped[0]).toMatch(/^c\.pdf: the archive holds more than 2 files/);
    const bySize = unpackZip(zip, { files: 200, bytes: PDF.length * 2 });
    expect(bySize.files).toHaveLength(2);
  });

  it('never expands a file past the size its archive declares', () => {
    // ten megabytes of zeros that the archive says are a thousand bytes
    const zip = zipSync({ 'big.pdf': new Uint8Array(10 * 1024 * 1024) }, { level: 9 });
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    dv.setUint32(22, 1000, true); // the local header's size
    for (let i = 0; i + 4 <= zip.length; i++)
      if (dv.getUint32(i, true) === 0x02014b50) {
        dv.setUint32(i + 24, 1000, true); // the central directory's size
        break;
      }
    const r = unpackZip(zip);
    expect(r.files).toHaveLength(1);
    expect(r.files[0].bytes.length).toBe(1000);
  });

  it('counts a stored file at its larger size, and leaves out a stored file whose sizes differ, an unknown packing method and a second file of one name', () => {
    // a stored (not deflated) file, as some tools write them
    const stored = zipSync({ 'a.pdf': [new Uint8Array(5000), { level: 0 }], 'b.pdf': PDF });
    expect(unpackZip(stored).files.map((f) => f.name)).toEqual(['a.pdf', 'b.pdf']);
    // the limit counts the packed size of a stored file too
    expect(unpackZip(stored, { files: 200, bytes: 4000 }).files.map((f) => f.name)).toEqual(['b.pdf']);
    // the central directory of a.pdf (stored) says 1,000 bytes unpacked; fflate would copy all 5,000
    const lying = stored.slice();
    const dv = new DataView(lying.buffer, lying.byteOffset, lying.byteLength);
    const central: number[] = [];
    for (let i = 0; i + 4 <= lying.length; i++) if (dv.getUint32(i, true) === 0x02014b50) central.push(i);
    dv.setUint32(central[0] + 24, 1000, true);
    const r = unpackZip(lying);
    expect(r.files.map((f) => f.name)).toEqual(['b.pdf']);
    expect(r.skipped).toEqual(['a.pdf: the archive gives two different sizes for it']);
    // a packing method other than stored or deflate: that file is left out, the others are read
    const odd = stored.slice();
    const dv2 = new DataView(odd.buffer, odd.byteOffset, odd.byteLength);
    for (let i = 0; i + 4 <= odd.length; i++) if (dv2.getUint32(i, true) === 0x02014b50) {
      dv2.setUint16(i + 10, 9, true); // the first entry: a.pdf
      break;
    }
    dv2.setUint16(8, 9, true); // its local header
    const o = unpackZip(odd);
    expect(o.files.map((f) => f.name)).toEqual(['b.pdf']);
    expect(o.skipped[0]).toMatch(/^a\.pdf: packed in a way that cannot be unpacked here \(method 9\)/);
  });

  it('leaves out a second file of the same name, which would otherwise replace the first without a word', () => {
    const zip = zipSync({ 'a.pdf': bytes('%PDF-1.4 first'), 'b.pdf': bytes('%PDF-1.4 second') }, { level: 0 });
    // rename b.pdf to a.pdf in its local header and in the central directory
    const from = bytes('b.pdf');
    for (let i = 0; i + from.length <= zip.length; i++) if (from.every((c, k) => zip[i + k] === c)) zip[i] = 'a'.charCodeAt(0);
    const r = unpackZip(zip);
    expect(r.files.map((f) => new TextDecoder().decode(f.bytes))).toEqual(['%PDF-1.4 first']);
    expect(r.skipped).toEqual(['a.pdf: a second file of the same name in the archive']);
  });

  it('throws for bytes that are not an archive', () => {
    expect(() => unpackZip(PDF)).toThrow();
  });

  it('leaves out folders, the Mac resource forks and hidden files', () => {
    expect(quietlyLeftOut('RHP_MADEUP/')).toBe(true);
    expect(quietlyLeftOut('__MACOSX/RHP_MADEUP/._x.pdf')).toBe(true);
    expect(quietlyLeftOut('RHP_MADEUP/.DS_Store')).toBe(true);
    expect(quietlyLeftOut('.hidden/x.pdf')).toBe(true);
    expect(quietlyLeftOut('RHP_MADEUP/x.pdf')).toBe(false);
  });
});

describe('the command line, given a folder with zip archives', () => {
  it('unpacks each archive beside the outputs under the files own names, and reads a file met twice once', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { distinctFiles, filesIn, filesUnder, unpackArchive } = await import('../src/cli/newCase');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veriipo-zip-'));
    try {
      const src = path.join(dir, 'in');
      fs.mkdirSync(path.join(src, 'RHP_MADEUP'), { recursive: true });
      const rhp = bytes('%PDF-1.4 made-up red herring prospectus');
      fs.writeFileSync(path.join(src, 'RHP_MADEUP', 'Made-Up_RHP.pdf'), rhp);
      fs.writeFileSync(
        path.join(src, 'RHP_MADEUP.zip'),
        zipSync({ 'RHP_MADEUP/Made-Up_RHP.pdf': rhp, 'RHP_MADEUP/GID.pdf': PDF, 'other/GID.pdf': bytes('%PDF-1.4 another'), 'win\\folder\\Made-Up_AD.pdf': bytes('%PDF-1.4 ad'), 'x\\..\\..\\evil.pdf': PDF, 'notes.txt': bytes('n') }),
      );
      // the folder walk takes the archive along with the files
      expect(filesIn(src).map((f) => path.relative(src, f))).toEqual([path.join('RHP_MADEUP', 'Made-Up_RHP.pdf'), 'RHP_MADEUP.zip']);
      // a file of another kind, an empty file and a link to nothing are listed with the reason, not read
      fs.writeFileSync(path.join(src, 'notes.txt'), 'n');
      fs.writeFileSync(path.join(src, 'empty.pdf'), '');
      fs.symlinkSync(path.join(src, 'gone.pdf'), path.join(src, 'link.pdf'));
      const walk = filesUnder(src);
      expect(walk.files.map((f) => path.relative(src, f))).toEqual([path.join('RHP_MADEUP', 'Made-Up_RHP.pdf'), 'RHP_MADEUP.zip']);
      expect(walk.left.map((l) => path.relative(src, l))).toEqual(['empty.pdf: the file is empty', 'link.pdf: a link to nothing', 'notes.txt: only PDF, XLSX, JSON and zip files are read']);
      for (const f of ['notes.txt', 'empty.pdf', 'link.pdf']) fs.rmSync(path.join(src, f));
      // outputs written inside the folder read are not read back on the next run
      fs.mkdirSync(path.join(src, 'out', 'unpacked'), { recursive: true });
      fs.writeFileSync(path.join(src, 'out', 'IC_Note_Made-Up.pdf'), PDF);
      expect(filesIn(src, path.join(src, 'out')).map((f) => path.relative(src, f))).toEqual([path.join('RHP_MADEUP', 'Made-Up_RHP.pdf'), 'RHP_MADEUP.zip']);
      fs.rmSync(path.join(src, 'out'), { recursive: true, force: true });
      const u = unpackArchive(path.join(src, 'RHP_MADEUP.zip'), path.join(dir, 'out', 'unpacked'));
      const to = path.join(dir, 'out', 'unpacked', 'RHP_MADEUP');
      // under their own names, a name met twice with " (2)", a path written with Windows slashes cut
      // to its own name; a path that climbs out of the archive ("..") is left out
      expect(u.files.map((f) => path.relative(to, f)).sort()).toEqual(['GID (2).pdf', 'GID.pdf', 'Made-Up_AD.pdf', 'Made-Up_RHP.pdf']);
      expect(u.left).toEqual(['notes.txt: only PDF, JSON and XLSX files can be read']);
      for (const f of u.files) expect(path.dirname(f)).toBe(to);
      // the prospectus is in the folder and in the archive: it is read once, from the folder
      const d = distinctFiles([path.join(src, 'RHP_MADEUP', 'Made-Up_RHP.pdf'), ...u.files]);
      expect(d.files).toHaveLength(u.files.length);
      expect(d.twins).toEqual([[path.join(to, 'Made-Up_RHP.pdf'), path.join(src, 'RHP_MADEUP', 'Made-Up_RHP.pdf')]]);
      // an archive that cannot be opened is reported, not thrown
      fs.writeFileSync(path.join(src, 'broken.zip'), PDF);
      const b = unpackArchive(path.join(src, 'broken.zip'), path.join(dir, 'out', 'unpacked'));
      expect(b.files).toEqual([]);
      expect(b.left[0]).toMatch(/could not be opened/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the class a new case records for a file typed from its first page', () => {
  it('is the class the name gave, or a closer one, never a more open one', async () => {
    const { manifestClass } = await import('../src/cli/newCase');
    // typed by its name: the type's own class, nothing written
    expect(manifestClass('RHP', 'RHP')).toBeUndefined();
    // a newspaper advertisement named after its city: typed from its first page, kept internal
    expect(manifestClass('OTHER', 'PRICE_BAND_AD')).toBe('INTERNAL');
    // a scanned policy extract with a plain name: closed further, which is its own default
    expect(manifestClass('OTHER', 'INVESTMENT_POLICY')).toBeUndefined();
    // a file the name calls public and the first page calls something else public
    expect(manifestClass('PRICE_BAND_AD', 'ANCHOR_ALLOCATION')).toBeUndefined();
  });
});
