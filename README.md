# birinchishop — Node.js client for the Birinchi Shop Partner API

Official, dependency-free Node.js (18+) client for the **[Birinchi Shop](https://birinchishop.uz) Partner API v1** —
a COD (cash on delivery) CPA affiliate network in Uzbekistan. Partners promote ready products; the network runs the
call center, warehouse and nationwide delivery and pays a fixed amount for every **delivered** order.

- ESM and CommonJS, TypeScript types included, zero dependencies (global `fetch` + `node:crypto`)
- Every REST endpoint of `/api/v1` (offers, links, orders, stats, events, AI insights, Meta ads, webhooks, test mode)
- Automatic retries for `429 rate_limited`, `5xx` and network errors (GET requests and `createOrder` with an `Idempotency-Key`)
- Pagination helpers, typed error classes, webhook signature verification, tracking-link builder
- Test mode (sandbox) with `bsk_test_` keys: build and check an integration without creating real orders

API docs: https://birinchishop.uz/api/v1/docs · OpenAPI: https://birinchishop.uz/api/v1/openapi.json ·
Guide for AI assistants: https://birinchishop.uz/api/v1/guide.md · More examples: https://github.com/Birinchishop/birinchishop-api-examples

## Install

```bash
npm install birinchishop
```

## Quick start

Create a key in the partner panel (**Dashboard → API**) with only the scopes you need. The key is a **server-side secret**:
keep it in an environment variable, never in browser code, a mobile app or a repository.

```js
import Birinchishop from 'birinchishop';          // or: const { Birinchishop } = require('birinchishop');

const bs = new Birinchishop({ apiKey: process.env.BSK_KEY }); // bsk_live_... or bsk_test_...; BSK_KEY is also read automatically

const { data: me } = await bs.getAccount();
console.log(me.name, me.balance, me.currency);

// Best-selling offers in stock with a good sale rate
const { data: offers, meta } = await bs.listOffers({ sort: 'best_selling', min_sale_rate: 25, limit: 10, lang: 'en' });
for (const o of offers) console.log(o.id, o.name, o.payout, o.sale_rate_percent);

// A tracking link for an offer (check offer.my_links first — do not create duplicates)
const { data: offer } = await bs.getOffer(offers[0].id);
const link = offer.my_links[0] ?? (await bs.createLink({ offer_id: offer.id, name: 'Instagram reels' })).data;
console.log(link.url, link.tracking_url_template);
```

Every method returns the API envelope unchanged: `{ data, meta?, request_id }`.

## Orders

```js
// All delivered orders (payout earned) — iterates over every page
for await (const order of bs.iterOrders({ conversion_status: 'sale', date_from: '2026-11-01' })) {
  console.log(order.id, order.payout, order.tracking?.click_id);
}
```

### Submitting an order — read this first

> **`createOrder` with a live key creates a REAL order.** A call center phones the customer and a courier delivers the product.
> Use it only for a real customer who asked to order, with their correct phone number.
> **Never send test, sample or fake orders — the account gets blocked.** Use a [test key](#test-mode-sandbox) to try your integration.
> It needs the `orders:write` scope, open to every partner account (up to 50 orders a day on a new account, 500 after 3 delivered orders).

```js
const res = await bs.createOrder(
  { link_id: 2001, phone: customer.phone, name: customer.name, region: customer.region, external_id: lead.id, sub1: 'reels' },
  { idempotencyKey: `lead-${lead.id}` },   // same key on retry => same order, never a duplicate
);
console.log(res.data.id, res.data.status, res.replayed ? '(already existed)' : '');
```

If you do not pass `idempotencyKey`, the SDK generates one per call, so its own retries are safe.
Pass your own stable key to stay safe across process restarts. The key may contain `A-Z a-z 0-9 . _ : -` (max 128 characters);
`link_id`, `phone` and the key format are checked before anything is sent.

## Errors

API errors throw `BirinchishopError` (or one of its subclasses). Branch on `error.code`, never on the message.

```js
import { BirinchishopError, ConflictError, RateLimitError, NetworkError } from 'birinchishop';
try {
  await bs.createOrder({ link_id: 2001, phone });
} catch (e) {
  if (e instanceof ConflictError) { /* 409, e.g. duplicate_order: same phone + offer within 24 h — do not retry */ }
  else if (e instanceof RateLimitError) { /* 429 after the SDK's own retries; see e.retryAfter */ }
  else if (e instanceof NetworkError) { /* no response: network_error | timeout | aborted */ }
  else if (e instanceof BirinchishopError) {
    if (e.code === 'insufficient_scope') { /* the key has no orders:write scope */ }
    console.error(e.status, e.code, e.message, e.requestId); // send request_id to support
  } else throw e;
}
```

Fields: `status` (HTTP, `0` for network errors and client-side checks), `code`, `message`, `details`, `requestId`,
`retryAfter` (seconds, on 429), `body`.

| Class | When |
|---|---|
| `InvalidRequestError` | 400 / 413 / 415 / 422, or a client-side check (`invalid_request`) |
| `AuthenticationError` | 401 (`unauthorized`, `key_revoked`, `key_expired`), or no key (`missing_api_key`) |
| `PermissionDeniedError` | 403 (`insufficient_scope`, `orders_write_not_allowed`, `ip_not_allowed`, `not_available_in_test_mode`, `test_mode_only`, ...) |
| `NotFoundError` | 404 (`offer_not_found`, `order_not_found`, ...) |
| `ConflictError` | 409 (`duplicate_order`, `link_limit_reached`, ...) |
| `RateLimitError` | 429 (`rate_limited` is retried automatically; `daily_order_limit` is not) |
| `ServerError` | 5xx (`internal_error`, `offer_temporarily_unavailable`, `http_502`, ...) |
| `NetworkError` | no HTTP response (`network_error`, `timeout`, `aborted`) |

All of them extend `BirinchishopError`, so existing `catch (e) { if (e instanceof BirinchishopError) ... }` code keeps working.
Other client-side codes: `invalid_response`, `http_<status>` (non-JSON reply), `browser_not_allowed`, `fetch_unavailable`.

Retries: GET requests and `createOrder` are retried up to `maxRetries` times (default 2) on `429 rate_limited`,
`5xx` (except `offer_temporarily_unavailable`) and network errors — waiting `Retry-After` seconds (max 60) or
0.5 s, 1 s, 2 s … (max 8 s) plus jitter. Other POST/PATCH/DELETE requests are never retried automatically.

## Events and webhooks

Poll the event feed with a cursor:

```js
let cursor = Number(await db.get('bsk_cursor') ?? 0);
for await (const ev of bs.iterEvents({ after: cursor, include_order: true })) {
  console.log(ev.type, ev.order_id, ev.previous_status, '→', ev.status, ev.conversion_status);
  cursor = ev.id;
}
await db.set('bsk_cursor', cursor);
```

Or receive signed webhooks (`kind: "json"`). Verify `X-Birinchishop-Signature` on the **raw** body:

```js
import express from 'express';
import { constructWebhookEvent, WebhookEventGuard, BirinchishopSignatureError } from 'birinchishop';

const guard = new WebhookEventGuard(); // exactly-once: drops redeliveries and outdated states

app.post('/hooks/birinchishop', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = constructWebhookEvent(req.body, req.get('X-Birinchishop-Signature'), process.env.BSK_WEBHOOK_SECRET);
  } catch (e) {
    return res.sendStatus(e instanceof BirinchishopSignatureError ? 401 : 400);
  }
  res.sendStatus(200);                 // answer within 10 s, do slow work after
  if (!guard.accept(event)) return;    // already processed (delivery is guaranteed with retries)
  if (event.test) { /* test event from a bsk_test_ key (also header X-Birinchishop-Test: true) */ }
  console.log(event.type, event.data.order_id, event.data.conversion_status);
});
```

`verifyWebhookSignature(rawBody, header, secret, { toleranceSec = 300 })` returns a boolean if you prefer.

Register endpoints with `createWebhook({ url, kind: 'json' | 'postback', events })` (scope `webhooks:manage`);
the signing `secret` is returned **once** in that response. Also: `listWebhooks()`, `updateWebhook(id, { is_active: false })`,
`deleteWebhook(id)`, `testWebhook(id)`, `listWebhookDeliveries(id, { limit: 20 })`.

### Postbacks (S2S)

A `kind: 'postback'` webhook is a `GET` to your tracker URL with `{macros}` replaced (URL-encoded). Every macro is in
`POSTBACK_MACROS`:

```js
await bs.createWebhook({
  kind: 'postback',
  url: 'https://tracker.example.com/postback?subid={click_id}&status={conversion_status}&payout={payout_earned}&currency={currency}&test={test}',
});
```

- `{payout}` is the offer payout on **every** event (also on `lead` and `rejected`); `{payout_earned}` is the payout on
  `sale` and `0` otherwise — use `{payout_earned}` for tracker revenue.
- `{test}` is `1` for test events (sent for a test key) and `0` for real ones — add `&test={test}` so your tracker can ignore them.

For Keitaro/Binom setups see
[integrations](https://github.com/Birinchishop/birinchishop-api-examples/tree/main/integrations).

### Tracking links

```js
import { fillTrackingUrl } from 'birinchishop';
fillTrackingUrl(link.tracking_url_template, { click_id: '{clickid}', sub1: '{campaign_id}' });
// → https://birinchishop.uz/l/<link>?click_id={clickid}&sub1={campaign_id}   (unused sub2..sub5 removed)
```

## Test mode (sandbox)

Create a **test key** in the panel (Dashboard → API → "Test key"). It looks like `bsk_test_<id>_<secret>`:

- reads (`/offers`, `/links`, `/orders`, `/stats`, ...) return your real data;
- `createOrder` and `createLink` run **every** live validation (phone, link, offer, stock, duplicates, rate limits,
  `Idempotency-Key`) but create **nothing** — no order, no call-center call, no payout. The response has
  `test: true`, a fake id ≥ 2 000 000 000 (`TEST_ID_BASE`) and, for orders, `live_orders_allowed`;
- your active webhooks/postbacks receive signed test events (`test: true`, header `X-Birinchishop-Test: true`, postback `{test}` = 1);
- `ads:write` is not available to test keys (`not_available_in_test_mode`).

```js
const bs = new Birinchishop({ apiKey: process.env.BSK_TEST_KEY });
bs.isTestMode();                                                          // true
const { data: order } = await bs.createOrder({ link_id: 2001, phone: '+998900000000' }); // nothing is created
await bs.getOrder(order.id);                                              // kept in memory for 24 h
const { data } = await bs.setTestOrderStatus(order.id, 'delivered');      // fires order.status_changed to your webhooks
console.log(data.previous_status, '→', data.order.status, data.webhooks.sent);
```

Test objects are not listed in `/orders`, `/stats` or `/events`. `setTestOrderStatus()` rejects with
`PermissionDeniedError` (`test_mode_only`) for a live key, without sending a request.

## All methods

| Method | Endpoint | Scope |
|---|---|---|
| `getAccount()` | `GET /me` | `account:read` |
| `listOffers(params)` / `iterOffers(params)` | `GET /offers` | `offers:read` |
| `getOffer(id, { lang })` | `GET /offers/{offer_id}` | `offers:read` |
| `listLinks(params)` / `iterLinks(params)` | `GET /links` | `links:read` |
| `getLink(id)` | `GET /links/{link_id}` | `links:read` |
| `createLink({ offer_id, name })` | `POST /links` | `links:write` |
| `listOrders(params)` / `iterOrders(params)` | `GET /orders` | `orders:read` |
| `getOrder(id)` | `GET /orders/{order_id}` | `orders:read` |
| `createOrder(body, { idempotencyKey })` | `POST /orders` — **real order** with a live key | `orders:write` |
| `setTestOrderStatus(id, status)` | `POST /sandbox/orders/{order_id}/status` — test key only | `orders:write` |
| `getOrderSaleChance(id)` | `GET /orders/{order_id}/sale-chance` | `insights:read` |
| `getStats(params)` | `GET /stats` | `stats:read` |
| `listEvents(params)` / `iterEvents(params)` | `GET /events` | `events:read` |
| `getInsights()` | `GET /insights` | `insights:read` |
| `getAdsStatus()` | `GET /ads/status` | `ads:read` |
| `listCampaigns({ period, include_archived })` | `GET /ads/campaigns` | `ads:read` |
| `pauseCampaign(id)` | `POST /ads/campaigns/{id}/pause` (immediate) | `ads:write` |
| `resumeCampaign(id)` | `POST /ads/campaigns/{id}/resume` (partner confirms) | `ads:write` |
| `changeCampaignBudget(id, { daily_budget, unit })` | `POST /ads/campaigns/{id}/budget` (partner confirms) | `ads:write` |
| `getAction(id)` | `GET /actions/{action_id}` | `ads:read` |
| `listWebhooks()` | `GET /webhooks` | `webhooks:manage` |
| `createWebhook(body)` | `POST /webhooks` | `webhooks:manage` |
| `updateWebhook(id, body)` | `PATCH /webhooks/{id}` | `webhooks:manage` |
| `deleteWebhook(id)` | `DELETE /webhooks/{id}` | `webhooks:manage` |
| `testWebhook(id)` | `POST /webhooks/{id}/test` | `webhooks:manage` |
| `listWebhookDeliveries(id, { limit })` | `GET /webhooks/{id}/deliveries` | `webhooks:manage` |
| `getReference()` | `GET /reference` | — |
| `isTestMode()` | — (`true` for a `bsk_test_` key) | — |
| `request(method, path, { query, body, headers, retry, signal })` | any endpoint (low level) | — |

Parameter and field names are exactly those of the [OpenAPI spec](https://birinchishop.uz/api/v1/openapi.json) (snake_case).
Every method also takes a last `opts` argument: `{ signal, headers, retry }`.

## Options

```js
new Birinchishop({
  apiKey: process.env.BSK_KEY,
  baseUrl: 'https://birinchishop.uz/api/v1',
  timeoutMs: 30000,
  maxRetries: 2,
  fetch: customFetch,   // e.g. undici with a proxy
  userAgent: 'my-app/1.0',  // appended to the User-Agent header
});
```

Exports besides the client: `verifyWebhookSignature`, `constructWebhookEvent`, `fillTrackingUrl`, the error classes, and the
constants `VERSION`, `API_VERSION`, `DEFAULT_BASE_URL`, `ORDER_STATUSES`, `CONVERSION_STATUSES`, `PAYOUT_STATUSES`,
`EVENT_TYPES`, `OFFER_SORTS`, `SCOPES`, `POSTBACK_MACROS`, `SIGNATURE_HEADER`, `TEST_HEADER`, `LIVE_KEY_PREFIX`,
`TEST_KEY_PREFIX`, `TEST_ID_BASE`. `Date` values are accepted in filters: `date_from` / `date_to` are sent as
Asia/Tashkent `YYYY-MM-DD`, `updated_since` as ISO 8601.

## Rules that matter

- Money is integer UZS. Date filters use Asia/Tashkent (UTC+5); timestamps are ISO 8601 UTC.
- Payout is earned only when an order is **delivered** (`conversion_status = "sale"`).
- One phone number cannot order the same offer twice within 24 hours, and at most 3 different offers per 24 hours.
- Customer phone numbers are always masked.
- Rate limits: 120 requests/minute per key, 30 orders/minute per account.

## Development

```bash
npm test            # node:test, no network (mock fetch + a 127.0.0.1 loopback server)
```

Changes: [CHANGELOG.md](CHANGELOG.md).

---

**O'zbekcha.** Birinchi Shop hamkorlik API'si uchun rasmiy Node.js kutubxonasi (bog'liqliksiz, Node 18+).
O'rnatish: `npm install birinchishop`. Kalitni panelda yarating (Dashboard → API) va faqat serverdagi `BSK_KEY` muhit o'zgaruvchisida saqlang.
`createOrder` — **haqiqiy zakaz**: call-center mijozga qo'ng'iroq qiladi. Sinov yoki soxta zakaz yubormang — akkaunt bloklanadi.
Integratsiyani sinash uchun `bsk_test_` sinov kalitidan foydalaning: tekshiruvlar ishlaydi, lekin hech narsa yaratilmaydi.

**Русский.** Официальный клиент Node.js для партнёрского API Birinchi Shop (без зависимостей, Node 18+).
Установка: `npm install birinchishop`. Ключ создаётся в панели (Dashboard → API) и хранится только на сервере (`BSK_KEY`).
`createOrder` создаёт **реальный заказ**: колл-центр звонит клиенту. Не отправляйте тестовые или фейковые заказы — аккаунт блокируется.
Для проверки интеграции используйте тестовый ключ `bsk_test_`: все проверки выполняются, но ничего не создаётся.

Registration is free: https://birinchishop.uz/register?utm_source=npm&utm_campaign=sdk-node ·
Support: https://t.me/birinchishop_support

## License

MIT. Using the API itself is subject to the partner agreement on birinchishop.uz.
