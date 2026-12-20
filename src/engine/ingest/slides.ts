// PowerPoint inputs (.pptx exposure summaries) are read into the same plain grid as a workbook: one
// sheet per slide, one row per paragraph or table row, with an empty row between blocks. A value
// then cites "'Slide 1'!C4", and the document viewer shows that cell. Pictures are not read.

import JSZip from 'jszip';
import type { WbCell, WbRow, WbSheet, WorkbookData } from './workbook';

const decode = (s: string) =>
  s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const paragraphs = (xml: string): string[] =>
  [...xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)]
    .map((p) => [...p[1].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b|<a:tab\b/g)].map((t) => (t[1] === undefined ? ' ' : decode(t[1]))).join('').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

const cell = (c: number, r: number, text: string): WbCell => ({ c, addr: `${String.fromCharCode(64 + c)}${r}`, v: text, text });

/** The slide files in the order the presentation shows them. */
async function slideOrder(zip: JSZip): Promise<string[]> {
  const rels = (await zip.file('ppt/_rels/presentation.xml.rels')?.async('string')) ?? '';
  const pres = (await zip.file('ppt/presentation.xml')?.async('string')) ?? '';
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/\bId="([^"]+)"/.exec(m[0])?.[1], /\bTarget="([^"]+)"/.exec(m[0])?.[1]]));
  const listed = [...pres.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)].map((m) => target.get(m[1])).filter((t): t is string => !!t);
  return listed.map((t) => (t.startsWith('/') ? t.slice(1) : `ppt/${t}`)).filter((f) => zip.file(f));
}

export async function readSlides(bytes: Uint8Array): Promise<WorkbookData & { pictures: number }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error('The file is not a readable PowerPoint file (.pptx). A file with a password, or an old .ppt file, must be saved again as .pptx.');
  }
  const sheets: WbSheet[] = [];
  let pictures = 0;
  for (const file of await slideOrder(zip)) {
    const xml = await zip.file(file)!.async('string');
    pictures += (xml.match(/<p:pic\b/g) ?? []).length;
    const rows: WbRow[] = [];
    let r = 1;
    for (const block of xml.matchAll(/<a:tbl>([\s\S]*?)<\/a:tbl>|<p:sp(?:\s[^>]*)?>([\s\S]*?)<\/p:sp>/g)) {
      if (block[1] !== undefined)
        for (const tr of block[1].matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
          const cells = [...tr[1].matchAll(/<a:tc(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/a:tc>)/g)].slice(0, 26).map((tc, i) => cell(i + 1, r, paragraphs(tc[1] ?? '').join(' '))).filter((c) => c.text);
          if (cells.length) rows.push({ r, cells });
          r++;
        }
      else for (const p of paragraphs(block[2])) rows.push({ r, cells: [cell(1, r++, p)] });
      r++; // an empty row ends the block
    }
    sheets.push({ name: `Slide ${sheets.length + 1}`, rows });
  }
  return { kind: 'workbook', slides: true, sheets, pictures };
}
