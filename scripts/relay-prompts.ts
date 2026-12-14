// Writes infra/appservice/claude-prompts.json: the SHA-256 hash of each system prompt the web app
// sends, with the limits of one request of that task, which the sites' relay applies (see
// src/engine/ai/relayPrompts.ts).
//   npx tsx scripts/relay-prompts.ts

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_PROMPTS, type SitePrompt } from '../src/engine/ai/relayPrompts';

export const relayPromptFile = (prompts: readonly SitePrompt[]) => ({
  prompts: prompts
    .map((p) => ({ task: p.task, sha256: crypto.createHash('sha256').update(p.system, 'utf8').digest('hex'), maxOutputTokens: p.maxOutputTokens, maxInputChars: p.maxInputChars, maxImages: p.maxImages, efforts: [...p.efforts] }))
    .sort((a, b) => a.task.localeCompare(b.task)),
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../infra/appservice/claude-prompts.json');
  fs.writeFileSync(out, JSON.stringify(relayPromptFile(SITE_PROMPTS), null, 2) + '\n');
  console.log(`${SITE_PROMPTS.length} prompts written to ${path.relative(process.cwd(), out)}`);
}
