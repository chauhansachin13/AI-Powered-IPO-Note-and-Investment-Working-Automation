// Writes a brotli copy (name.br) beside each text-like file of a folder, for server.mjs to send to
// browsers that accept it. A copy that saves less than a tenth of the file is not kept.
//
//   node infra/appservice/precompress.mjs <folder>

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.svg', '.txt', '.csv', '.wasm', '.ftl', '.bcmap', '.pfb', '.ttf', '.otf', '.ico']);
const MIN_BYTES = 1024;

export function precompress(dir) {
  let files = 0;
  let before = 0;
  let after = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && COMPRESS.has(path.extname(e.name).toLowerCase())) {
        const data = fs.readFileSync(full);
        if (data.length < MIN_BYTES) continue;
        const br = zlib.brotliCompressSync(data, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length },
        });
        if (br.length > data.length * 0.9) continue;
        fs.writeFileSync(full + '.br', br);
        files++;
        before += data.length;
        after += br.length;
      }
    }
  };
  walk(dir);
  return { files, before, after };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(dir)) {
    console.error('usage: node infra/appservice/precompress.mjs <folder>');
    process.exit(1);
  }
  const r = precompress(dir);
  console.log(`Compressed ${r.files} files: ${(r.before / 1e6).toFixed(1)} MB to ${(r.after / 1e6).toFixed(1)} MB`);
}
