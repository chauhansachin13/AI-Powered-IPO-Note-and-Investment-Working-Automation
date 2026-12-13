import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * The cloud OCR function for the development server only: /api/ocr is answered by the same handler
 * the Azure deployment runs (api/src/ocrHandler.js), so the switch on the New Case screen can be
 * tried locally. The address and key of the OCR resource come from the environment, or from the
 * private file ~/.veriipo/azure.env (VERIIPO_AZURE_ENV names another); without them the function
 * answers "not set up" and the switch is not offered. Nothing of this is in the built site.
 */
function devCloudOcr(): Plugin {
  return {
    name: 'veriipo-dev-cloud-ocr',
    apply: 'serve',
    configureServer(server) {
      if (process.env.VITEST) return; // the test runner starts a server of its own; the function has its own tests
      const require = createRequire(import.meta.url);
      const { handleOcr, createLimiter } = require('./api/src/ocrHandler.js');
      const env: Record<string, string | undefined> = { AZURE_DI_ENDPOINT: process.env.AZURE_DI_ENDPOINT, AZURE_DI_KEY: process.env.AZURE_DI_KEY };
      const file = process.env.VERIIPO_AZURE_ENV ?? path.join(os.homedir(), '.veriipo', 'azure.env');
      if ((!env.AZURE_DI_ENDPOINT || !env.AZURE_DI_KEY) && fs.existsSync(file)) {
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
          const m = /^\s*(AZURE_DI_ENDPOINT|AZURE_DI_KEY)\s*=\s*(.*?)\s*$/.exec(line);
          if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
      }
      const limiter = createLimiter();
      server.middlewares.use('/api/ocr', (req, res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (c: Buffer) => {
          size += c.length;
          if (size <= 5_000_000) chunks.push(c);
        });
        req.on('end', () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k.toLowerCase()] = v;
          void handleOcr({ method: req.method ?? 'GET', headers, body: chunks.length ? Buffer.concat(chunks) : null }, env, { fetch, limiter }).then((r: { status: number; headers: Record<string, string>; jsonBody: unknown }) => {
            res.writeHead(r.status, r.headers);
            res.end(JSON.stringify(r.jsonBody));
          });
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devCloudOcr()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    sourcemap: false,
  },
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 120000,
    hookTimeout: 300000,
  },
});
