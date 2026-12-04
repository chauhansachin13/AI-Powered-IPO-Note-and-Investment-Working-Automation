// Copy runtime assets into public/ before dev and build, so the app never loads code or data
// from a third-party CDN: PDF.js fonts, character maps and wasm; the Tesseract.js worker and
// LSTM cores; and the source files of each prepared reference case (for the page viewer).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const nm = path.join(root, 'node_modules');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else if (!fs.existsSync(b) || fs.statSync(b).size !== fs.statSync(a).size) fs.copyFileSync(a, b);
  }
}

for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const from = path.join(nm, 'pdfjs-dist', d);
  if (fs.existsSync(from)) copyDir(from, path.join(pub, 'pdfjs', d));
}

fs.mkdirSync(path.join(pub, 'tesseract'), { recursive: true });
fs.copyFileSync(path.join(nm, 'tesseract.js', 'dist', 'worker.min.js'), path.join(pub, 'tesseract', 'worker.min.js'));
for (const f of fs.readdirSync(path.join(nm, 'tesseract.js-core'))) {
  if (/-lstm\.wasm\.js$/.test(f)) fs.copyFileSync(path.join(nm, 'tesseract.js-core', f), path.join(pub, 'tesseract', f));
}

// reference case source files
const manifests = fs.existsSync(path.join(root, 'data', 'cases')) ? fs.readdirSync(path.join(root, 'data', 'cases')).filter((f) => f.endsWith('.case.json')) : [];
const byName = new Map();
for (const mf of manifests) {
  const m = JSON.parse(fs.readFileSync(path.join(root, 'data', 'cases', mf), 'utf8'));
  for (const d of m.documents) byName.set(path.basename(d.path), d.path);
}
let copied = 0;
const casesDir = path.join(pub, 'cases');
if (fs.existsSync(casesDir)) {
  for (const slug of fs.readdirSync(casesDir)) {
    const cf = path.join(casesDir, slug, 'case.json');
    if (!fs.existsSync(cf)) continue;
    const data = JSON.parse(fs.readFileSync(cf, 'utf8'));
    for (const [docId, url] of Object.entries(data.files ?? {})) {
      const doc = data.docs.find((d) => d.docId === docId);
      const src = doc && byName.get(doc.fileName);
      if (!src) continue;
      const dest = path.join(pub, url.replace(/^\//, ''));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(path.join(root, src)).size) fs.copyFileSync(path.join(root, src), dest);
      copied++;
    }
  }
}
console.log(`assets ready (pdf.js, tesseract, ${copied} case files)`);
