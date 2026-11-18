'use strict';
// The real global fetch against a loopback HTTP server (127.0.0.1, no internet).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Birinchishop } = require('../src/index.cjs');

test('real fetch: GET, POST and error envelope', async (t) => {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.headers.authorization !== 'Bearer bsk_live_loop_x') {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: { code: 'unauthorized', message: 'Invalid API key.' }, request_id: 'req_a' }));
      }
      if (req.method === 'POST') {
        res.statusCode = 201;
        return res.end(JSON.stringify({ data: { echo: JSON.parse(raw), key: req.headers['idempotency-key'] }, request_id: 'req_d' }));
      }
      res.end(JSON.stringify({ data: { path: req.url, ua: req.headers['user-agent'] }, request_id: 'req_b' }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const baseUrl = `http://127.0.0.1:${srv.address().port}/api/v1`;

  const c = new Birinchishop({ apiKey: 'bsk_live_loop_x', baseUrl });
  const g = await c.listOffers({ search: 'soat', in_stock_only: true });
  assert.equal(g.data.path, '/api/v1/offers?search=soat&in_stock_only=true');
  assert.match(g.data.ua, /^birinchishop-node\//);

  const p = await c.createLink({ offer_id: 7, name: 'Ўзбек' });
  assert.deepEqual(p.data.echo, { offer_id: 7, name: 'Ўзбек' });

  await assert.rejects(() => new Birinchishop({ apiKey: 'bsk_live_wrong', baseUrl }).getAccount(),
    (e) => e.status === 401 && e.code === 'unauthorized' && e.requestId === 'req_a');

  await assert.rejects(() => new Birinchishop({ apiKey: 'x', baseUrl: 'http://127.0.0.1:9/api/v1', maxRetries: 0 }).getAccount(),
    (e) => e.code === 'network_error');
});
