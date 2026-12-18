// The files given to the New case screen in one go: a dropped folder is walked through with its
// subfolders, a folder chosen with "Choose a folder" comes as its files, and a zip archive (the
// exchanges publish an IPO's documents as zip files) is unpacked by ../engine/ingest/archive.ts.

import { quietlyLeftOut, unpackZip, ZIP_FILE } from '../engine/ingest/archive';

/**
 * The entries of a drop. They are taken while the drop event lasts: the browser empties the
 * drop's list of items once the event is over.
 */
export function dropEntries(dt: DataTransfer): { entries: FileSystemEntry[]; files: File[] } {
  const entries: FileSystemEntry[] = [];
  for (const it of Array.from(dt.items ?? [])) {
    if (it.kind !== 'file' || typeof it.webkitGetAsEntry !== 'function') continue;
    const e = it.webkitGetAsEntry();
    if (e) entries.push(e);
  }
  return { entries, files: Array.from(dt.files) };
}

const fileOf = (e: FileSystemFileEntry) => new Promise<File>((res, rej) => e.file(res, rej));

/** Every entry of a folder: the browser hands them over in batches until it hands over none. */
async function entriesOf(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) return all;
    all.push(...batch);
  }
}

/**
 * The files of a drop: the files themselves, and for a dropped folder every file in it and in its
 * subfolders, in name order. Hidden files and folders are left out.
 */
export async function droppedFiles(drop: { entries: FileSystemEntry[]; files: File[] }): Promise<File[]> {
  if (!drop.entries.some((e) => e.isDirectory)) return drop.files;
  const out: File[] = [];
  const walk = async (e: FileSystemEntry): Promise<void> => {
    if (e.name.startsWith('.')) return;
    if (e.isFile) out.push(await fileOf(e as FileSystemFileEntry));
    else if (e.isDirectory) for (const c of (await entriesOf(e as FileSystemDirectoryEntry)).sort((a, b) => a.name.localeCompare(b.name))) await walk(c);
  };
  for (const e of drop.entries) await walk(e);
  return out;
}

export interface GivenFile {
  /** the name the type is guessed from: the file's own name, for a file from an archive too */
  name: string;
  bytes: Uint8Array;
}

/**
 * The files to add: each zip archive unpacked into its readable files; a hidden file (a folder's
 * .DS_Store, say) left out without a word. Returns what is left out, with the reason, for the
 * analyst to see.
 */
export async function expandArchives(files: File[], readable: RegExp): Promise<{ files: GivenFile[]; notAdded: string[] }> {
  const out: GivenFile[] = [];
  const notAdded: string[] = [];
  for (const f of files) {
    const where = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (quietlyLeftOut(where)) continue;
    if (ZIP_FILE.test(f.name)) {
      try {
        const z = unpackZip(new Uint8Array(await f.arrayBuffer()));
        out.push(...z.files.map((u) => ({ name: u.name, bytes: u.bytes })));
        notAdded.push(...z.skipped.map((s) => `${f.name}: ${s}`));
        if (!z.files.length && !z.skipped.length) notAdded.push(`${f.name}: the archive holds no file`);
      } catch (e) {
        notAdded.push(`${f.name}: the archive could not be opened (${String((e as Error).message ?? e)})`);
      }
    } else if (!readable.test(f.name)) notAdded.push(`${f.name}: only PDF, JSON and XLSX files, or zip archives of them, can be read`);
    else if (f.size === 0) notAdded.push(`${f.name}: the file is empty`);
    else out.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  return { files: out, notAdded };
}
