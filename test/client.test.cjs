'use strict';
// No network: every test injects a mock fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  Birinchishop, BirinchishopError, BirinchishopSignatureError,
  verifyWebhookSignature, constructWebhookEvent, WebhookEventGuard, fillTrackingUrl, VERSION,
  InvalidRequestError, AuthenticationError, PermissionDeniedError, NotFoundError, ConflictError,
  RateLimitError, ServerError, NetworkError,
  POSTBACK_MACROS, TEST_HEADER, TEST_KEY_PREFIX, LIVE_KEY_PREFIX, TEST_ID_BASE,
} = require('../src/index.cjs');

const KEY = 'bsk_live_test_xxxxxxxx';
const TEST_KEY = 'bsk_test_AAAAAAAAAAAA_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function mockFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = queue.shift();
    if (!r) throw new Error('unexpected request ' + url);
    if (r.throw) throw r.throw;
    return new Response(r.text ?? JSON.stringify(r.json), { status: r.status ?? 200, headers: r.headers ?? { 'content-type': 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}
const ok = (data, meta) => ({ json: { data, ...(meta ? { meta } : {}), request_id: 'req_1' } });
const client = (fetch, extra = {}) => new Birinchishop({ apiKey: KEY, fetch, maxRetries: 2, ...extra });

test('requires an API key', () => {
  const old = process.env.BSK_KEY; delete process.env.BSK_KEY;
  assert.throws(() => new Birinchishop({ fetch: async () => {} }), (e) => e.code === 'missing_api_key');
  if (old !== undefined) process.env.BSK_KEY = old;
});

test('reads BSK_KEY from env', () => {
  process.env.BSK_KEY = KEY;
  const c = new Birinchishop({ fetch: async () => {} });
  assert.equal(c.apiKey, KEY);
  delete process.env.BSK_KEY;
});

test('getAccount sends auth, accept and user-agent headers', async () => {
  const f = mockFetch([ok({ id: 7, balance: 1000, currency: 'UZS' })]);
  const r = await client(f).getAccount();
  assert.equal(r.data.id, 7);
  assert.equal(r.request_id, 'req_1');
  const { url, init } = f.calls[0];
  assert.equal(url, 'https://birinchishop.uz/api/v1/me');
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(init.headers['User-Agent'], `birinchishop-node/${VERSION}`);
});

test('listOffers serializes query params (bools, arrays, skips empty)', async () => {
  const f = mockFetch([ok([], { page: 1, limit: 20, total: 0, total_pages: 0 })]);
  await client(f).listOffers({ search: 'soat', sort: 'best_selling', in_stock_only: false, ids: [1, 2], min_payout: undefined, lang: 'ru' });
  const u = new URL(f.calls[0].url);
  assert.equal(u.pathname, '/api/v1/offers');
  assert.equal(u.searchParams.get('search'), 'soat');
  assert.equal(u.searchParams.get('in_stock_only'), 'false');
  assert.equal(u.searchParams.get('ids'), '1,2');
  assert.equal(u.searchParams.get('lang'), 'ru');
  assert.equal(u.searchParams.has('min_payout'), false);
});

test('path ids are validated and encoded', async () => {
  const f = mockFetch([ok({ id: 5 }), ok({ order_id: 9, percent: 40 }), ok({ id: 3 })]);
  const c = client(f);
  await c.getOffer(5, { lang: 'en' });
  await c.getOrderSaleChance(9);
  await c.getLink('3');
  assert.equal(f.calls[0].url, 'https://birinchishop.uz/api/v1/offers/5?lang=en');
  assert.equal(f.calls[1].url, 'https://birinchishop.uz/api/v1/orders/9/sale-chance');
  assert.equal(f.calls[2].url, 'https://birinchishop.uz/api/v1/links/3');
  await assert.rejects(() => c.getOrder('1/../me'), (e) => e.code === 'invalid_request');
  assert.equal(f.calls.length, 3);
});

test('createLink posts JSON', async () => {
  const f = mockFetch([{ status: 201, json: { data: { id: 11, offer_id: 432 }, request_id: 'r' } }]);
  const r = await client(f).createLink({ offer_id: 432, name: 'Reels' });
  assert.equal(r.data.id, 11);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(f.calls[0].body, { offer_id: 432, name: 'Reels' });
});

test('createOrder always sends an Idempotency-Key and keeps it across retries', async () => {
  const f = mockFetch([
    { status: 500, json: { error: { code: 'internal_error', message: 'x' }, request_id: 'a' } },
    { status: 201, json: { data: { id: 99, status: 'new' }, request_id: 'b' } },
  ]);
  const r = await client(f, { maxRetries: 1 }).createOrder({ link_id: 1, phone: '+998901234567' });
  assert.equal(r.data.id, 99);
  const k1 = f.calls[0].init.headers['Idempotency-Key'];
  const k2 = f.calls[1].init.headers['Idempotency-Key'];
  assert.match(k1, /^[0-9a-f-]{36}$/);
  assert.equal(k1, k2);
});

test('createOrder uses the given Idempotency-Key and reports replays', async () => {
  const f = mockFetch([{ status: 200, json: { data: { id: 99 }, request_id: 'b' }, headers: { 'content-type': 'application/json', 'Idempotent-Replayed': 'true' } }]);
  const r = await client(f).createOrder({ link_id: 1, phone: '+998901234567', external_id: 'crm-1' }, { idempotencyKey: 'crm-1' });
  assert.equal(f.calls[0].init.headers['Idempotency-Key'], 'crm-1');
  assert.equal(r.replayed, true);
});

test('API errors become BirinchishopError with code, status, details, requestId', async () => {
  const f = mockFetch([{ status: 409, json: { error: { code: 'duplicate_order', message: 'dup', details: [{ field: 'phone' }] }, request_id: 'req_x' } }]);
  await assert.rejects(() => client(f).createOrder({ link_id: 1, phone: '+998901234567' }), (e) => {
    assert.ok(e instanceof BirinchishopError);
    assert.equal(e.status, 409);
    assert.equal(e.code, 'duplicate_order');
    assert.equal(e.requestId, 'req_x');
    assert.deepEqual(e.details, [{ field: 'phone' }]);
    return true;
  });
  assert.equal(f.calls.length, 1, 'business errors are never retried');
});

test('429 rate_limited is retried after Retry-After', async () => {
  const f = mockFetch([
    { status: 429, json: { error: { code: 'rate_limited', message: 'slow' }, request_id: 'a' }, headers: { 'content-type': 'application/json', 'Retry-After': '0' } },
    ok([]),
  ]);
  const r = await client(f).listOrders();
  assert.deepEqual(r.data, []);
  assert.equal(f.calls.length, 2);
});

test('daily_order_limit (429) and offer_temporarily_unavailable (503) are not retried', async () => {
  const f1 = mockFetch([{ status: 429, json: { error: { code: 'daily_order_limit', message: 'x' }, request_id: 'a' } }]);
  await assert.rejects(() => client(f1).createOrder({ link_id: 1, phone: '+998901234567' }), (e) => e.code === 'daily_order_limit');
  assert.equal(f1.calls.length, 1);
  const f2 = mockFetch([{ status: 503, json: { error: { code: 'offer_temporarily_unavailable', message: 'x' }, request_id: 'a' } }]);
  await assert.rejects(() => client(f2).createOrder({ link_id: 1, phone: '+998901234567' }), (e) => e.status === 503);
  assert.equal(f2.calls.length, 1);
});

test('other POSTs (e.g. pause/resume) are not retried on 5xx', async () => {
  const f = mockFetch([{ status: 502, text: 'Bad gateway', headers: {} }]);
  await assert.rejects(() => client(f).resumeCampaign(4), (e) => e.status === 502 && e.code === 'http_502');
  assert.equal(f.calls.length, 1);
});

test('network errors on GET are retried, then raised as network_error', async () => {
  const f = mockFetch([{ throw: new TypeError('fetch failed') }, { throw: new TypeError('fetch failed') }]);
  await assert.rejects(() => client(f, { maxRetries: 1 }).getInsights(), (e) => e.code === 'network_error' && e.status === 0);
  assert.equal(f.calls.length, 2);
});

test('timeout is raised as code=timeout', async () => {
  const f = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  await assert.rejects(() => client(f, { timeoutMs: 20, maxRetries: 0 }).getAccount(), (e) => e.code === 'timeout');
});

test('all endpoints map to the documented method + path', async () => {
  const expected = [
    ['getAccount', [], 'GET', '/me'],
    ['listOffers', [], 'GET', '/offers'],
    ['getOffer', [1], 'GET', '/offers/1'],
    ['listLinks', [], 'GET', '/links'],
    ['createLink', [{ offer_id: 1 }], 'POST', '/links'],
    ['getLink', [2], 'GET', '/links/2'],
    ['listOrders', [], 'GET', '/orders'],
    ['getOrder', [3], 'GET', '/orders/3'],
    ['getStats', [{ group_by: 'offer' }], 'GET', '/stats'],
    ['listEvents', [{ after: 5 }], 'GET', '/events'],
    ['getOrderSaleChance', [3], 'GET', '/orders/3/sale-chance'],
    ['setTestOrderStatus', [2000000001, 'delivered'], 'POST', '/sandbox/orders/2000000001/status'],
    ['getInsights', [], 'GET', '/insights'],
    ['getAdsStatus', [], 'GET', '/ads/status'],
    ['listCampaigns', [{ period: '30d' }], 'GET', '/ads/campaigns'],
    ['pauseCampaign', [4], 'POST', '/ads/campaigns/4/pause'],
    ['resumeCampaign', [4], 'POST', '/ads/campaigns/4/resume'],
    ['changeCampaignBudget', [4, { daily_budget: 50000 }], 'POST', '/ads/campaigns/4/budget'],
    ['getAction', [6], 'GET', '/actions/6'],
    ['listWebhooks', [], 'GET', '/webhooks'],
    ['createWebhook', [{ url: 'https://example.com/h' }], 'POST', '/webhooks'],
    ['updateWebhook', [8, { is_active: true }], 'PATCH', '/webhooks/8'],
    ['deleteWebhook', [8], 'DELETE', '/webhooks/8'],
    ['testWebhook', [8], 'POST', '/webhooks/8/test'],
    ['listWebhookDeliveries', [8, { limit: 10 }], 'GET', '/webhooks/8/deliveries'],
    ['getReference', [], 'GET', '/reference'],
  ];
  const f = mockFetch(expected.map(() => ok({})));
  const c = client(f, { apiKey: TEST_KEY });
  for (const [m, args] of expected) await c[m](...args);
  expected.forEach(([m, , method, path], i) => {
    assert.equal(f.calls[i].init.method, method, m);
    assert.equal(new URL(f.calls[i].url).pathname, '/api/v1' + path, m);
  });
});

test('every operationId in openapi.json has an SDK method', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const specPath = path.join(__dirname, 'fixtures', 'openapi.json');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const skip = new Set(['mcp']); // MCP is JSON-RPC for AI clients, not a REST resource
  const c = client(async () => {});
  for (const [p, item] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!op.operationId || skip.has(op.operationId)) continue;
      assert.equal(typeof c[op.operationId], 'function', `${method.toUpperCase()} ${p} -> ${op.operationId}`);
    }
  }
});

test('iterOrders walks all pages', async () => {
  const f = mockFetch([
    ok([{ id: 1 }, { id: 2 }], { page: 1, limit: 2, total: 3, total_pages: 2 }),
    ok([{ id: 3 }], { page: 2, limit: 2, total: 3, total_pages: 2 }),
  ]);
  const ids = [];
  for await (const o of client(f).iterOrders({ status: 'delivered', limit: 2 })) ids.push(o.id);
  assert.deepEqual(ids, [1, 2, 3]);
  assert.equal(new URL(f.calls[1].url).searchParams.get('page'), '2');
  assert.equal(new URL(f.calls[1].url).searchParams.get('status'), 'delivered');
});

test('iterEvents follows next_cursor until has_more=false', async () => {
  const f = mockFetch([
    ok([{ id: 10 }, { id: 11 }], { next_cursor: 11, has_more: true }),
    ok([{ id: 12 }], { next_cursor: 12, has_more: false }),
  ]);
  const ids = [];
  for await (const e of client(f).iterEvents({ after: 9, include_order: true })) ids.push(e.id);
  assert.deepEqual(ids, [10, 11, 12]);
  assert.equal(new URL(f.calls[0].url).searchParams.get('after'), '9');
  assert.equal(new URL(f.calls[1].url).searchParams.get('after'), '11');
  assert.equal(new URL(f.calls[1].url).searchParams.get('include_order'), 'true');
});

// ─── Webhook signature ────────────────────────────────────────────────
const SECRET = 'whsec_test';
function sign(body, t) { return `t=${t},v1=${crypto.createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`; }

test('verifyWebhookSignature accepts a valid signature (string and Buffer bodies)', () => {
  const body = JSON.stringify({ id: 'evt_1', type: 'order.created', data: { order_id: 1 } });
  const t = Math.floor(Date.now() / 1000);
  assert.equal(verifyWebhookSignature(body, sign(body, t), SECRET), true);
  assert.equal(verifyWebhookSignature(Buffer.from(body), sign(body, t), SECRET), true);
  assert.equal(verifyWebhookSignature(new TextEncoder().encode(body), sign(body, t), SECRET), true);
});

test('verifyWebhookSignature rejects tampering, wrong secret, old timestamps and junk', () => {
  const body = '{"id":"evt_1"}';
  const t = Math.floor(Date.now() / 1000);
  assert.equal(verifyWebhookSignature(body + ' ', sign(body, t), SECRET), false);
  assert.equal(verifyWebhookSignature(body, sign(body, t), 'other'), false);
  assert.equal(verifyWebhookSignature(body, sign(body, t - 301), SECRET), false);
  assert.equal(verifyWebhookSignature(body, sign(body, t - 301), SECRET, { toleranceSec: 600 }), true);
  assert.equal(verifyWebhookSignature(body, '', SECRET), false);
  assert.equal(verifyWebhookSignature(body, undefined, SECRET), false);
  assert.equal(verifyWebhookSignature(body, `t=${t},v1=zz`, SECRET), false);
  assert.equal(verifyWebhookSignature(body, `v1=${'a'.repeat(64)}`, SECRET), false);
  assert.throws(() => verifyWebhookSignature({ id: 1 }, sign(body, t), SECRET), TypeError);
});

test('constructWebhookEvent returns the parsed event or throws', () => {
  const body = JSON.stringify({ id: 'evt_5', type: 'order.status_changed', data: { order_id: 2, status: 'delivered', conversion_status: 'sale' } });
  const t = 1_800_000_000;
  const evt = constructWebhookEvent(body, sign(body, t), SECRET, { now: t + 10 });
  assert.equal(evt.data.conversion_status, 'sale');
  assert.throws(() => constructWebhookEvent(body, sign(body, t), SECRET, { now: t + 1000 }), BirinchishopSignatureError);
});

test('fillTrackingUrl fills given values and drops unused placeholders', () => {
  const tpl = 'https://birinchishop.uz/l/abc123?click_id={click_id}&sub1={sub1}&sub2={sub2}&sub3={sub3}&sub4={sub4}&sub5={sub5}';
  assert.equal(fillTrackingUrl(tpl, { click_id: '{clickid}', sub1: 'camp 1&x' }),
    'https://birinchishop.uz/l/abc123?click_id={clickid}&sub1=camp%201%26x');
  assert.equal(fillTrackingUrl(tpl), 'https://birinchishop.uz/l/abc123');
});

// ─── 0.2.0: test mode (sandbox), error subclasses, postback macros ─────

test('isTestMode follows the key prefix', () => {
  assert.equal(client(async () => {}).isTestMode(), false);
  assert.equal(client(async () => {}, { apiKey: TEST_KEY }).isTestMode(), true);
  assert.equal(TEST_KEY_PREFIX, 'bsk_test_');
  assert.equal(LIVE_KEY_PREFIX, 'bsk_live_');
  assert.equal(TEST_ID_BASE, 2000000000);
});

test('setTestOrderStatus refuses a live key without sending a request', async () => {
  const f = mockFetch([]);
  await assert.rejects(() => client(f).setTestOrderStatus(2000000001, 'delivered'), (e) => {
    assert.ok(e instanceof PermissionDeniedError);
    assert.ok(e instanceof BirinchishopError);
    assert.equal(e.code, 'test_mode_only');
    return true;
  });
  assert.equal(f.calls.length, 0);
});

test('setTestOrderStatus with a test key posts the status and is not retried', async () => {
  const f = mockFetch([
    ok({ order: { id: 2000000001, status: 'delivered', test: true }, previous_status: 'new', webhooks: { matched: 0, sent: 0, skipped_rate_limit: 0 } }),
  ]);
  const r = await client(f, { apiKey: TEST_KEY }).setTestOrderStatus('2000000001', 'delivered');
  assert.equal(r.data.order.status, 'delivered');
  assert.equal(r.data.previous_status, 'new');
  const { url, init, body } = f.calls[0];
  assert.equal(init.method, 'POST');
  assert.equal(new URL(url).pathname, '/api/v1/sandbox/orders/2000000001/status');
  assert.deepEqual(body, { status: 'delivered' });
  assert.equal(init.headers.Authorization, `Bearer ${TEST_KEY}`);

  const f2 = mockFetch([{ status: 500, json: { error: { code: 'internal_error', message: 'x' }, request_id: 'a' } }]);
  await assert.rejects(() => client(f2, { apiKey: TEST_KEY }).setTestOrderStatus(2000000001, 'shipping'), ServerError);
  assert.equal(f2.calls.length, 1, 'sandbox status changes are not retried');
});

test('createOrder with a test key is the same request; the response carries test + live_orders_allowed', async () => {
  const f = mockFetch([{ status: 201, json: { data: { id: 2000000123, status: 'new', test: true, live_orders_allowed: false }, request_id: 'r' },
    headers: { 'content-type': 'application/json', 'X-Birinchishop-Mode': 'test' } }]);
  const r = await client(f, { apiKey: TEST_KEY }).createOrder({ link_id: 1, phone: '+998901234567' }, { idempotencyKey: 'lead-1' });
  assert.equal(r.data.test, true);
  assert.equal(r.data.live_orders_allowed, false);
  assert.ok(r.data.id >= TEST_ID_BASE);
  assert.equal(f.calls[0].init.headers['Idempotency-Key'], 'lead-1');
  assert.equal(new URL(f.calls[0].url).pathname, '/api/v1/orders');
});

test('not_available_in_test_mode maps to PermissionDeniedError', async () => {
  const f = mockFetch([{ status: 403, json: { error: { code: 'not_available_in_test_mode', message: 'x' }, request_id: 'a' } }]);
  await assert.rejects(() => client(f, { apiKey: TEST_KEY }).pauseCampaign(1),
    (e) => e instanceof PermissionDeniedError && e.code === 'not_available_in_test_mode' && e.name === 'PermissionDeniedError');
});

test('HTTP statuses map to error subclasses (all extend BirinchishopError)', async () => {
  const cases = [
    [400, 'invalid_request', InvalidRequestError], [413, 'payload_too_large', InvalidRequestError],
    [422, 'invalid_request', InvalidRequestError], [401, 'unauthorized', AuthenticationError],
    [403, 'insufficient_scope', PermissionDeniedError], [404, 'order_not_found', NotFoundError],
    [409, 'duplicate_order', ConflictError], [429, 'daily_order_limit', RateLimitError],
    [503, 'offer_temporarily_unavailable', ServerError], [418, 'teapot', BirinchishopError],
  ];
  for (const [status, code, Cls] of cases) {
    const f = mockFetch([{ status, json: { error: { code, message: 'x' }, request_id: 'a' } }]);
    await assert.rejects(() => client(f).createLink({ offer_id: 1 }), (e) => {
      assert.ok(e instanceof Cls, `${status} -> ${Cls.name}`);
      assert.ok(e instanceof BirinchishopError);
      assert.equal(e.status, status);
      assert.equal(e.code, code);
      return true;
    });
  }
  const f = mockFetch([{ throw: new TypeError('fetch failed') }]);
  await assert.rejects(() => client(f, { maxRetries: 0 }).getAccount(), (e) => e instanceof NetworkError && e.code === 'network_error');
  const old = process.env.BSK_KEY; delete process.env.BSK_KEY;
  assert.throws(() => new Birinchishop({ fetch: async () => {} }), (e) => e instanceof AuthenticationError && e.code === 'missing_api_key');
  assert.throws(() => new Birinchishop({ apiKey: '   ', fetch: async () => {} }), (e) => e.code === 'missing_api_key');
  if (old !== undefined) process.env.BSK_KEY = old;
});

test('createOrder validates required fields and the Idempotency-Key format before sending', async () => {
  const f = mockFetch([]);
  const c = client(f);
  await assert.rejects(() => c.createOrder({ phone: '+998901234567' }), (e) => e instanceof InvalidRequestError && e.details[0].field === 'link_id');
  await assert.rejects(() => c.createOrder({ link_id: 1 }), (e) => e instanceof InvalidRequestError && e.details[0].field === 'phone');
  await assert.rejects(() => c.createOrder({ link_id: 1, phone: '+998901234567' }, { idempotencyKey: 'bad key!' }),
    (e) => e.code === 'invalid_request' && e.details[0].field === 'Idempotency-Key');
  await assert.rejects(() => c.createOrder({ link_id: 1, phone: '+998901234567' }, { idempotencyKey: 'x'.repeat(129) }), InvalidRequestError);
  assert.equal(f.calls.length, 0);
});

test('path ids: digit strings only, max int32', async () => {
  const f = mockFetch([ok({ id: 2147483647 })]);
  const c = client(f);
  await c.getOrder(2147483647);
  for (const bad of [0, -1, 1.5, 2147483648, '1e3', ' 3', '0x10', '', null, true]) {
    await assert.rejects(() => c.getOrder(bad), InvalidRequestError, String(bad));
  }
  assert.equal(f.calls.length, 1);
});

test('Date filters: date_from/date_to as Asia/Tashkent YYYY-MM-DD, updated_since as ISO', async () => {
  const f = mockFetch([ok([], { page: 1, limit: 20, total: 0, total_pages: 0 })]);
  await client(f).listOrders({ date_from: new Date('2026-11-01T20:30:00Z'), date_to: new Date('2026-11-02T10:00:00Z'), updated_since: new Date('2026-11-01T00:00:00Z') });
  const q = new URL(f.calls[0].url).searchParams;
  assert.equal(q.get('date_from'), '2026-11-02'); // 20:30 UTC = 01:30 next day in Tashkent
  assert.equal(q.get('date_to'), '2026-11-02');
  assert.equal(q.get('updated_since'), '2026-11-01T00:00:00.000Z');
});

test('postback macros include payout_earned and test', () => {
  assert.ok(POSTBACK_MACROS.includes('payout_earned'));
  assert.ok(POSTBACK_MACROS.includes('test'));
  assert.ok(Object.isFrozen(POSTBACK_MACROS));
  const spec = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'openapi.json'), 'utf8'));
  const fromSpec = spec['x-postback-macros'] || spec.info?.['x-postback-macros'];
  if (fromSpec) assert.deepEqual([...POSTBACK_MACROS], fromSpec);
});

test('test webhook events are recognisable; non-object bodies are rejected', () => {
  const t = 1_800_000_000;
  const body = '{"id":"evt_test_abc","type":"order.created","test":true,"data":{"order_id":2000000001}}';
  const evt = constructWebhookEvent(body, sign(body, t), SECRET, { now: t });
  assert.equal(evt.test, true);
  assert.equal(TEST_HEADER, 'x-birinchishop-test');
  assert.throws(() => constructWebhookEvent('42', sign('42', t), SECRET, { now: t }), TypeError);
  assert.throws(() => constructWebhookEvent('not json', sign('not json', t), SECRET, { now: t }), SyntaxError);
});

test('WebhookEventGuard: exactly-once, newest state wins', async () => {
  const evt = (n, order, at) => ({ id: `evt_${n}`, type: 'order.status_changed', created_at: at, data: { order_id: order, order: { id: order } } });
  const g = new WebhookEventGuard();
  assert.equal(g.accept(evt(1, 7, '2026-12-01T10:00:00.000Z')), true);
  assert.equal(g.accept(evt(1, 7, '2026-12-01T10:00:00.000Z')), false); // redelivery
  assert.equal(g.accept(evt(3, 7, '2026-12-01T12:00:00.000Z')), true);
  assert.equal(g.accept(evt(2, 7, '2026-12-01T11:00:00.000Z')), false); // overtaken, older state
  assert.equal(g.accept(evt(4, 8, '2026-12-01T09:00:00.000Z')), true);
  assert.equal(g.accept({ type: 'x' }), true);
  const small = new WebhookEventGuard({ maxEvents: 2 });
  for (const n of [1, 2, 3]) assert.equal(small.accept(evt(n, n, '2026-12-01T10:00:00.000Z')), true);
  assert.equal(small.accept(evt(1, 1, '2026-12-01T10:00:00.000Z')), true); // evicted
  const seen = new Set();
  const claim = async (k) => (seen.has(k) ? false : (seen.add(k), true));
  assert.equal(await new WebhookEventGuard({ claim }).acceptAsync(evt(5, 5, '2026-12-01T10:00:00.000Z')), true);
  assert.equal(await new WebhookEventGuard({ claim }).acceptAsync(evt(5, 5, '2026-12-01T10:00:00.000Z')), false);
  assert.throws(() => new WebhookEventGuard({ maxEvents: 0 }), RangeError);
});
