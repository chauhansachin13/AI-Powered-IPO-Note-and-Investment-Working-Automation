// Files packed in a zip archive. The exchanges publish an IPO's documents as zip files (the
// prospectus, the forms, the anchor letter, the advertisements), so a new case can be opened from
// the archives as downloaded. The readable files are taken out in name order; folders, hidden files
// and the resource forks a Mac adds are left out without a word, and every other file left out is
// named with the reason.
//
// Limits: at most ZIP_LIMITS.files files and ZIP_LIMITS.bytes bytes from one archive, counted before
// anything is expanded from the larger of the two sizes the archive declares for each file (packed
// and unpacked). A deflated file is never expanded past its declared unpacked size, and a stored
// file is copied at its packed size, so a stored file whose two sizes differ is refused; an archive
// that understates a deflated file's size gives a cut-off file, which then fails to read and is
// shown as failed. Only the two usual packing methods are read (stored and deflate); a file packed
// another way, or a second file of the same name, is left out with the reason.

import { unzipSync } from 'fflate';

/** the kinds of file a case reads */
export const READABLE_FILE = /\.(pdf|json|xlsx)$/i;
export const ZIP_FILE = /\.zip$/i;
export const ZIP_LIMITS = { files: 200, bytes: 600 * 1024 * 1024 };

export interface Unpacked {
  /** the file's own name, without the folders it had in the archive */
  name: string;
  /** its path inside the archive */
  path: string;
  bytes: Uint8Array;
}

export interface UnpackResult {
  files: Unpacked[];
  /** each file left out, with the reason: "<path>: <reason>" */
  skipped: string[];
}

/** a folder entry, a file inside a folder a Mac adds to archives, or a hidden file */
export const quietlyLeftOut = (p: string) => {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return p.endsWith('/') || !parts.length || parts[0] === '__MACOSX' || parts.some((x) => x.startsWith('.'));
};

/**
 * The readable files of a zip archive. Throws when the bytes are not a zip archive (the caller
 * shows the message against the file).
 */
export function unpackZip(bytes: Uint8Array, limits: { files: number; bytes: number } = ZIP_LIMITS): UnpackResult {
  const skipped: string[] = [];
  const names = new Set<string>();
  let count = 0;
  let total = 0;
  const taken = unzipSync(bytes, {
    filter: (f) => {
      if (quietlyLeftOut(f.name)) return false;
      if (names.has(f.name)) {
        skipped.push(`${f.name}: a second file of the same name in the archive`);
        return false;
      }
      names.add(f.name);
      if (ZIP_FILE.test(f.name)) {
        skipped.push(`${f.name}: an archive inside the archive (unpack it and add its files)`);
        return false;
      }
      if (!READABLE_FILE.test(f.name)) {
        skipped.push(`${f.name}: only PDF, JSON and XLSX files can be read`);
        return false;
      }
      if (f.originalSize === 0) {
        skipped.push(`${f.name}: the file is empty`);
        return false;
      }
      if (f.compression !== 0 && f.compression !== 8) {
        skipped.push(`${f.name}: packed in a way that cannot be unpacked here (method ${f.compression}); unpack the archive and add the file`);
        return false;
      }
      if (f.compression === 0 && f.size !== f.originalSize) {
        skipped.push(`${f.name}: the archive gives two different sizes for it`);
        return false;
      }
      const size = Math.max(f.size, f.originalSize);
      if (count + 1 > limits.files || total + size > limits.bytes) {
        skipped.push(`${f.name}: the archive holds more than ${limits.files} files or ${Math.round(limits.bytes / 1024 / 1024)} MB; add the rest from an unpacked folder`);
        return false;
      }
      count += 1;
      total += size;
      return true;
    },
  });
  const files = Object.keys(taken)
    .sort((a, b) => a.localeCompare(b))
    // the own name only: no folder of the archive (written with either slash) reaches a path on disk
    .map((p) => ({ name: p.split(/[\\/]/).filter(Boolean).pop() ?? p, path: p, bytes: taken[p] }));
  return { files, skipped };
}
