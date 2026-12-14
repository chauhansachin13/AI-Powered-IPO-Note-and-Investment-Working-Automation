// The page images of the second reading in the browser: a scanned page rendered as for OCR (2,600
// pixels wide, at a scale between 1 and 4) and cut into four overlapping tiles, each a JPEG. Only a
// document of the case with a stored file can be rendered; any other page has no image.

import * as pdfjs from 'pdfjs-dist';
import { type PageImages, type PageTile, pageImageScale, tileBoxes } from '../../engine/ai/second';
import { PDFJS_OPTIONS, browserPlatform } from '../platform';

export function browserPageImages(fileUrl: (docId: string) => Promise<string | null>): PageImages {
  const open = new Map<string, Promise<any>>();
  const doc = (docId: string) => {
    let p = open.get(docId);
    if (!p) {
      p = (async () => {
        const url = await fileUrl(docId);
        if (!url) return null;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Could not load the document to read its page image (${res.status}).`);
        return pdfjs.getDocument({ data: new Uint8Array(await res.arrayBuffer()), ...PDFJS_OPTIONS } as any).promise;
      })();
      open.set(docId, p);
      p.catch(() => open.delete(docId));
    }
    return p;
  };
  return async (docId, pageNo) => {
    const pdf = await doc(docId);
    if (!pdf || pageNo < 1 || pageNo > pdf.numPages) return [];
    const page = await pdf.getPage(pageNo);
    const at1 = page.getViewport({ scale: 1 });
    const rendered = await browserPlatform().renderPage(page, pageImageScale(at1.width, at1.height));
    const src = rendered.image as HTMLCanvasElement;
    return tileBoxes(src.width, src.height).map((b): PageTile => {
      const c = document.createElement('canvas');
      c.width = b.w;
      c.height = b.h;
      c.getContext('2d')!.drawImage(src, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      return { mediaType: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.9).split(',')[1] };
    });
  };
}
