// Prepare the reference case for the web app: run ingestion and extraction once (parses are
// cached), then write public/cases/<id>/case.json and copy the source files next to it so the
// page viewer can show the cited pages. Run after changing extraction:
//   npx tsx scripts/prepare-web-case.ts [data/cases/tonbo.case.json] [--copy-only]

import fs from 'node:fs';
import path from 'node:path';
import { useNodePlatform, terminateOcr, REPO_ROOT } from '../src/cli/nodePlatform';
import { buildCaseData } from '../src/cli/buildCase';
import { readManifest } from '../src/cli/loadCase';
import { buildPagesFile } from '../src/engine/ai/corpus';

const manifestFile = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'data/cases/tonbo.case.json';
const copyOnly = process.argv.includes('--copy-only');
const m = readManifest(manifestFile);
const slug = m.caseId.split('-')[0];
const outDir = path.join(REPO_ROOT, 'public', 'cases', slug);
const docsDir = path.join(outDir, 'docs');
fs.mkdirSync(docsDir, { recursive: true });

if (copyOnly) {
  // used by the production build: copy the source files listed in case.json
  const data = JSON.parse(fs.readFileSync(path.join(outDir, 'case.json'), 'utf8'));
  const byName = new Map(m.documents.map((d) => [path.basename(d.path), d.path]));
  for (const [docId, url] of Object.entries<string>(data.files ?? {})) {
    const doc = data.docs.find((d: any) => d.docId === docId);
    const src = byName.get(doc?.fileName);
    if (!src) continue;
    fs.copyFileSync(path.join(REPO_ROOT, src), path.join(REPO_ROOT, 'public', url.replace(/^\//, '')));
  }
  console.log(`copied ${Object.keys(data.files ?? {}).length} source files to ${path.relative(REPO_ROOT, docsDir)}`);
} else {
  useNodePlatform();
  const built = await buildCaseData(manifestFile);
  const files: Record<string, string> = {};
  for (const f of built.files) {
    const ext = path.extname(f.fileName).toLowerCase();
    const name = `${f.docId}${ext}`;
    fs.copyFileSync(f.abs, path.join(docsDir, name));
    files[f.docId] = `/cases/${slug}/docs/${name}`;
  }
  // text of the public pages, loaded by the web app only when the language model is used
  const pages = buildPagesFile(built.data.docs, built.parsed);
  fs.writeFileSync(path.join(outDir, 'pages.json'), JSON.stringify(pages));
  const data = { ...built.data, files, pagesUrl: `/cases/${slug}/pages.json` };
  fs.writeFileSync(path.join(outDir, 'case.json'), JSON.stringify(data));
  const index = { cases: [{ id: data.caseId, slug, title: data.title, url: `/cases/${slug}/case.json`, reference: true }] };
  fs.writeFileSync(path.join(REPO_ROOT, 'public', 'cases', 'index.json'), JSON.stringify(index, null, 2));
  console.log(`wrote public/cases/${slug}/case.json (${(fs.statSync(path.join(outDir, 'case.json')).size / 1e6).toFixed(2)} MB), ${built.files.length} files`);
  console.log(`wrote public/cases/${slug}/pages.json (${(fs.statSync(path.join(outDir, 'pages.json')).size / 1e6).toFixed(2)} MB), ${Object.values(pages.docs).reduce((n, p) => n + p.length, 0)} public pages`);
  await terminateOcr();
}
