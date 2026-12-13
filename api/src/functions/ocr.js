// GET /api/ocr: whether cloud OCR is set up on this site. POST /api/ocr: read one page image.
'use strict';

const { app } = require('@azure/functions');
const { handleOcr, createLimiter } = require('../ocrHandler');

const limiter = createLimiter();

app.http('ocr', {
  methods: ['GET', 'POST'],
  authLevel: 'anonymous',
  route: 'ocr',
  handler: async (request) => {
    const headers = {};
    for (const [k, v] of request.headers.entries()) headers[k.toLowerCase()] = v;
    const body = request.method === 'POST' ? Buffer.from(await request.arrayBuffer()) : null;
    return handleOcr({ method: request.method, headers, body }, process.env, { fetch, limiter });
  },
});
