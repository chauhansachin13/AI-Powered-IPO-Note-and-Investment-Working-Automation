// Writes infra/appservice/claude-prompts.json: the SHA-256 hashes of the system prompts the web app
// sends, which the sites' relay passes on (see src/engine/ai/relayPrompts.ts).
//   npx tsx scripts/relay-prompts.ts

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_PROMPTS } from '../src/engine/ai/relayPrompts';

export const relayPromptFile = (prompts: readonly string[]) => ({ sha256: prompts.map((p) => crypto.createHash('sha256').update(p, 'utf8').digest('hex')).sort() });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../infra/appservice/claude-prompts.json');
  fs.writeFileSync(out, JSON.stringify(relayPromptFile(SITE_PROMPTS), null, 2) + '\n');
  console.log(`${SITE_PROMPTS.length} prompts written to ${path.relative(process.cwd(), out)}`);
}
