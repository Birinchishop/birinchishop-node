# birinchishop — Node.js client for the Birinchi Shop Partner API

Official, dependency-free Node.js (18+) client for the **[Birinchi Shop](https://birinchishop.uz) Partner API v1** —
a COD (cash on delivery) CPA affiliate network in Uzbekistan. Partners promote ready products; the network runs the
call center, warehouse and nationwide delivery and pays a fixed amount for every **delivered** order.

- ESM and CommonJS, TypeScript types included, zero dependencies (global `fetch` + `node:crypto`)
- Every REST endpoint of `/api/v1` (offers, links, orders, stats, events, AI insights, Meta ads, webhooks)
- Automatic retries for `429 rate_limited`, `5xx` and network errors (GET requests and `createOrder` with an `Idempotency-Key`)
- Pagination helpers, webhook signature verification, tracking-link builder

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

const bs = new Birinchishop({ apiKey: process.env.BSK_KEY }); // BSK_KEY is also read automatically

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

> **`createOrder` creates a REAL order.** A call center phones the customer and a courier delivers the product.
> Use it only for a real customer who asked to order, with their correct phone number.
> **Never send test, sample or fake orders — the account gets blocked.**
> It needs the `orders:write` scope and an account with at least 3 delivered orders (or admin approval).

```js
const res = await bs.createOrder(
  { link_id: 2001, phone: customer.phone, name: customer.name, region: customer.region, external_id: lead.id, sub1: 'reels' },
  { idempotencyKey: `lead-${lead.id}` },   // same key on retry => same order, never a duplicate
);
console.log(res.data.id, res.data.status, res.replayed ? '(already existed)' : '');
```

If you do not pass `idempotencyKey`, the SDK generates one per call, so its own retries are safe.
Pass your own stable key to stay safe across process restarts.

## Errors

API errors throw `BirinchishopError`. Branch on `error.code`, never on the message.

```js
import { BirinchishopError } from 'birinchishop';
try {
  await bs.createOrder({ link_id: 2001, phone });
} catch (e) {
  if (!(e instanceof BirinchishopError)) throw e;
  switch (e.code) {
    case 'duplicate_order':          /* same phone + offer within 24 h — do not retry */ break;
    case 'orders_write_not_allowed': /* needs 3 delivered orders or admin approval */ break;
    case 'out_of_stock': case 'offer_inactive': case 'offer_temporarily_unavailable': break;
    default: console.error(e.status, e.code, e.message, e.requestId); // send request_id to support
  }
}
```

Fields: `status` (HTTP, `0` for network errors), `code`, `message`, `details`, `requestId`, `retryAfter` (seconds, on 429).
Client-side codes: `network_error`, `timeout`, `aborted`, `missing_api_key`, `http_<status>` (non-JSON reply).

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
import { constructWebhookEvent, BirinchishopSignatureError } from 'birinchishop';

app.post('/hooks/birinchishop', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = constructWebhookEvent(req.body, req.get('X-Birinchishop-Signature'), process.env.BSK_WEBHOOK_SECRET);
  } catch (e) {
    return res.sendStatus(e instanceof BirinchishopSignatureError ? 401 : 400);
  }
  res.sendStatus(200);                 // answer within 10 s, do slow work after
  // Events may arrive twice or out of order: deduplicate by event.id
  console.log(event.type, event.data.order_id, event.data.conversion_status);
});
```

`verifyWebhookSignature(rawBody, header, secret, { toleranceSec = 300 })` returns a boolean if you prefer.

Register endpoints with `createWebhook({ url, kind: 'json' | 'postback', events })` (scope `webhooks:manage`);
the signing `secret` is returned **once** in that response. For S2S postbacks to Keitaro/Binom see
[integrations](https://github.com/Birinchishop/birinchishop-api-examples/tree/main/integrations).

### Tracking links

```js
import { fillTrackingUrl } from 'birinchishop';
fillTrackingUrl(link.tracking_url_template, { click_id: '{clickid}', sub1: '{campaign_id}' });
// → https://birinchishop.uz/l/<link>?click_id={clickid}&sub1={campaign_id}   (unused sub2..sub5 removed)
```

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
| `createOrder(body, { idempotencyKey })` | `POST /orders` — **real order** | `orders:write` |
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
});
```

## Rules that matter

- Money is integer UZS. Date filters use Asia/Tashkent (UTC+5); timestamps are ISO 8601 UTC.
- Payout is earned only when an order is **delivered** (`conversion_status = "sale"`).
- One phone number cannot order the same offer twice within 24 hours, and at most 3 different offers per 24 hours.
- Customer phone numbers are always masked.
- Rate limits: 120 requests/minute per key, 30 orders/minute per account.

---

**O'zbekcha.** Birinchi Shop hamkorlik API'si uchun rasmiy Node.js kutubxonasi (bog'liqliksiz, Node 18+).
O'rnatish: `npm install birinchishop`. Kalitni panelda yarating (Dashboard → API) va faqat serverdagi `BSK_KEY` muhit o'zgaruvchisida saqlang.
`createOrder` — **haqiqiy zakaz**: call-center mijozga qo'ng'iroq qiladi. Sinov yoki soxta zakaz yubormang — akkaunt bloklanadi.

**Русский.** Официальный клиент Node.js для партнёрского API Birinchi Shop (без зависимостей, Node 18+).
Установка: `npm install birinchishop`. Ключ создаётся в панели (Dashboard → API) и хранится только на сервере (`BSK_KEY`).
`createOrder` создаёт **реальный заказ**: колл-центр звонит клиенту. Не отправляйте тестовые или фейковые заказы — аккаунт блокируется.

Registration is free: https://birinchishop.uz/register?utm_source=npm&utm_campaign=sdk-node ·
Support: https://t.me/birinchishop_support

## License

MIT. Using the API itself is subject to the partner agreement on birinchishop.uz.
