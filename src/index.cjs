'use strict';
// Official Node.js client for the Birinchi Shop Partner API (v1).
// Docs: https://birinchishop.uz/api/v1/docs  OpenAPI: https://birinchishop.uz/api/v1/openapi.json
// No dependencies: uses the global fetch of Node.js 18+ and node:crypto.

const crypto = require('node:crypto');

const VERSION = '1.0.0';
const API_VERSION = '2026-10-23';
const DEFAULT_BASE_URL = 'https://birinchishop.uz/api/v1';

const ORDER_STATUSES = Object.freeze(['new', 'processing', 'callback', 'confirmed', 'packed', 'shipping', 'delivered', 'returned', 'cancelled']);
const CONVERSION_STATUSES = Object.freeze(['lead', 'approved', 'sale', 'rejected']);
const PAYOUT_STATUSES = Object.freeze(['pending', 'earned', 'under_review', 'none']);
const EVENT_TYPES = Object.freeze(['order.created', 'order.status_changed']);
const OFFER_SORTS = Object.freeze(['recommended', 'newest', 'best_selling', 'highest_payout', 'highest_stock', 'highest_lead_bonus']);
const SCOPES = Object.freeze(['account:read', 'offers:read', 'links:read', 'links:write', 'orders:read', 'orders:write',
  'stats:read', 'events:read', 'webhooks:manage', 'insights:read', 'ads:read', 'ads:write']);
const POSTBACK_MACROS = Object.freeze(['click_id', 'sub1', 'sub2', 'sub3', 'sub4', 'sub5', 'order_id', 'external_id', 'status',
  'conversion_status', 'payout', 'payout_earned', 'customer_price', 'currency', 'offer_id', 'link_id', 'event', 'event_id',
  'timestamp', 'test']);
const SIGNATURE_HEADER = 'x-birinchishop-signature';
/** Present (value "true") on test events sent for a test key. The event body also has `test: true`. */
const TEST_HEADER = 'x-birinchishop-test';
/** Key prefixes: live keys create real orders, test keys (sandbox) never create anything. */
const LIVE_KEY_PREFIX = 'bsk_live_';
const TEST_KEY_PREFIX = 'bsk_test_';
/** Test (sandbox) objects get ids from this value up. */
const TEST_ID_BASE = 2000000000;
const MAX_ID = 2147483647;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

/** Error returned by the API (`{ error: { code, message, details }, request_id }`) or raised by the client. */
class BirinchishopError extends Error {
  constructor(message, { status = 0, code = 'unknown_error', details, requestId, retryAfter, body, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = new.target.name;
    this.status = status;          // HTTP status, 0 for network/timeout errors
    this.code = code;              // stable machine-readable code: branch on this, not on message
    this.details = details;        // e.g. [{ field, message }] for invalid_request
    this.requestId = requestId;    // send to support if an error repeats
    this.retryAfter = retryAfter;  // seconds, from Retry-After / RateLimit-Reset (429)
    this.body = body;
  }
}

// Subclasses group errors by HTTP status; catching BirinchishopError still catches every one of them.
/** 400 / 413 / 415 / 422, or a client-side check (`invalid_request`). */
class InvalidRequestError extends BirinchishopError {}
/** 401 (`unauthorized`, `key_revoked`, `key_expired`), or no key (`missing_api_key`). */
class AuthenticationError extends BirinchishopError {}
/** 403 (`insufficient_scope`, `orders_write_not_allowed`, `not_available_in_test_mode`, `test_mode_only`, ...). */
class PermissionDeniedError extends BirinchishopError {}
/** 404 (`offer_not_found`, `order_not_found`, ...). */
class NotFoundError extends BirinchishopError {}
/** 409 (`duplicate_order`, `link_limit_reached`, ...). */
class ConflictError extends BirinchishopError {}
/** 429 (`rate_limited` is retried automatically; `daily_order_limit` is not). */
class RateLimitError extends BirinchishopError {}
/** 5xx (`internal_error`, `offer_temporarily_unavailable`, `http_502`, ...). */
class ServerError extends BirinchishopError {}
/** No HTTP response: `network_error`, `timeout` or `aborted` (status 0). */
class NetworkError extends BirinchishopError {}

/** Picks the error subclass for an HTTP status. */
function errorClassFor(status) {
  if ([400, 413, 415, 422].includes(status)) return InvalidRequestError;
  if (status === 401) return AuthenticationError;
  if (status === 403) return PermissionDeniedError;
  if (status === 404) return NotFoundError;
  if (status === 409) return ConflictError;
  if (status === 429) return RateLimitError;
  if (status >= 500) return ServerError;
  return BirinchishopError;
}

class BirinchishopSignatureError extends Error {
  constructor(message) { super(message); this.name = 'BirinchishopSignatureError'; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// YYYY-MM-DD of a Date in Asia/Tashkent (UTC+5, no DST): the API's date filters are Tashkent dates.
const tashkentDate = (d) => new Date(d.getTime() + 5 * 3600e3).toISOString().slice(0, 10);

function toQuery(params) {
  if (!params) return '';
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) qs.set(k, v.join(','));
    else if (v instanceof Date) qs.set(k, k === 'date_from' || k === 'date_to' ? tashkentDate(v) : v.toISOString());
    else qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

function pathId(v, name) {
  const n = typeof v === 'string' ? (/^\d{1,10}$/.test(v) ? Number(v) : NaN) : (typeof v === 'number' ? v : NaN);
  if (!Number.isInteger(n) || n < 1 || n > MAX_ID) throw new InvalidRequestError(`${name} must be a positive integer`, { code: 'invalid_request' });
  return n;
}

function parseRetryAfter(headers) {
  const ra = headers.get('retry-after') ?? headers.get('ratelimit-reset');
  if (ra == null) return undefined;
  const n = Number(ra);
  if (Number.isFinite(n)) return Math.max(0, n);
  const d = Date.parse(ra);
  return Number.isFinite(d) ? Math.max(0, Math.ceil((d - Date.now()) / 1000)) : undefined;
}

class Birinchishop {
  /**
   * @param {object} [options]
   * @param {string} [options.apiKey] API key `bsk_live_...` or `bsk_test_...` (default: process.env.BSK_KEY)
   * @param {string} [options.baseUrl] default https://birinchishop.uz/api/v1
   * @param {number} [options.timeoutMs] per-request timeout, default 30000
   * @param {number} [options.maxRetries] retries for 429 rate_limited, 5xx and network errors, default 2
   * @param {typeof fetch} [options.fetch] custom fetch implementation
   * @param {string} [options.userAgent] appended to the User-Agent header
   */
  constructor(options = {}) {
    if (typeof window !== 'undefined' && typeof document !== 'undefined' && !options.dangerouslyAllowBrowser) {
      throw new BirinchishopError('The API key is a server-side secret: do not use this client in a browser.', { code: 'browser_not_allowed' });
    }
    const env = typeof process !== 'undefined' && process.env ? process.env : {};
    this.apiKey = String(options.apiKey ?? env.BSK_KEY ?? '').trim();
    if (!this.apiKey) throw new AuthenticationError('API key is required: pass { apiKey } or set BSK_KEY.', { code: 'missing_api_key' });
    this.baseUrl = String(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.maxRetries = options.maxRetries ?? 2;
    this._fetch = options.fetch ?? globalThis.fetch;
    if (typeof this._fetch !== 'function') throw new BirinchishopError('fetch is not available: use Node.js 18+ or pass { fetch }.', { code: 'fetch_unavailable' });
    this.userAgent = `birinchishop-node/${VERSION}${options.userAgent ? ` ${options.userAgent}` : ''}`;
  }

  /**
   * True for a test (sandbox) key `bsk_test_...`: reads return real data, but POST /orders and POST /links
   * run every live validation and create NOTHING (response has `test: true` and a fake id >= 2000000000).
   */
  isTestMode() { return this.apiKey.startsWith(TEST_KEY_PREFIX); }

  /**
   * Low-level request. Returns the parsed JSON envelope `{ data, meta?, request_id }`.
   * @param {string} method
   * @param {string} path e.g. "/offers"
   * @param {{ query?: object, body?: object, headers?: object, retry?: boolean, signal?: AbortSignal }} [opts]
   */
  async request(method, path, { query, body, headers = {}, retry, signal } = {}) {
    const url = `${this.baseUrl}${path}${toQuery(query)}`;
    const canRetry = retry ?? (method === 'GET');
    const h = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      'User-Agent': this.userAgent,
      ...headers,
    };
    let payload;
    if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }

    for (let attempt = 0; ; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('timeout')), this.timeoutMs);
      const onAbort = () => ctrl.abort(signal.reason);
      if (signal) { if (signal.aborted) ctrl.abort(signal.reason); else signal.addEventListener('abort', onAbort, { once: true }); }
      let res;
      try {
        res = await this._fetch(url, { method, headers: h, body: payload, signal: ctrl.signal });
      } catch (e) {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (signal?.aborted) throw new NetworkError('Request aborted', { code: 'aborted', cause: e });
        const timedOut = ctrl.signal.aborted;
        if (canRetry && attempt < this.maxRetries) { await sleep(this._backoff(attempt)); continue; }
        throw new NetworkError(timedOut ? `Request timed out after ${this.timeoutMs} ms` : `Network error: ${e.message}`,
          { code: timedOut ? 'timeout' : 'network_error', cause: e });
      }
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);

      const text = await res.text();
      let json;
      try { json = text ? JSON.parse(text) : {}; } catch { json = undefined; }
      if (res.ok && json !== undefined) {
        if (res.headers.get('idempotent-replayed') === 'true') json.replayed = true;
        return json;
      }

      const err = json?.error;
      const retryAfter = parseRetryAfter(res.headers);
      const e = new (errorClassFor(res.status))(err?.message || `HTTP ${res.status}`, {
        status: res.status,
        code: err?.code || (res.ok ? 'invalid_response' : `http_${res.status}`),
        details: err?.details,
        requestId: json?.request_id ?? res.headers.get('x-request-id') ?? undefined,
        retryAfter,
        body: json ?? text,
      });
      const transient = (res.status === 429 && e.code === 'rate_limited')
        || (res.status >= 500 && e.code !== 'offer_temporarily_unavailable');
      if (canRetry && transient && attempt < this.maxRetries) {
        const wait = retryAfter !== undefined ? Math.min(retryAfter, 60) * 1000 : this._backoff(attempt);
        await sleep(wait);
        continue;
      }
      throw e;
    }
  }

  _backoff(attempt) { return Math.min(8000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250); }

  // ─── Account ───────────────────────────────────────────────
  /** GET /me — scope account:read */
  getAccount(opts) { return this.request('GET', '/me', opts); }

  // ─── Offers ────────────────────────────────────────────────
  /** GET /offers — scope offers:read. Paginated (page, limit ≤ 100). */
  listOffers(params = {}, opts) { return this.request('GET', '/offers', { ...opts, query: params }); }
  /** GET /offers/{offer_id} — scope offers:read */
  async getOffer(offerId, params = {}, opts) { return this.request('GET', `/offers/${pathId(offerId, 'offer_id')}`, { ...opts, query: params }); }

  // ─── Links ─────────────────────────────────────────────────
  /** GET /links — scope links:read. Paginated. */
  listLinks(params = {}, opts) { return this.request('GET', '/links', { ...opts, query: params }); }
  /** GET /links/{link_id} — scope links:read */
  async getLink(linkId, opts) { return this.request('GET', `/links/${pathId(linkId, 'link_id')}`, opts); }
  /**
   * POST /links — scope links:write. Body: { offer_id, name? }. Check offer.my_links first to avoid duplicates.
   * With a test key the link is validated but NOT created (`test: true`).
   */
  createLink(body, opts) { return this.request('POST', '/links', { ...opts, body }); }

  // ─── Orders ────────────────────────────────────────────────
  /** GET /orders — scope orders:read. Paginated. */
  listOrders(params = {}, opts) { return this.request('GET', '/orders', { ...opts, query: params }); }
  /** GET /orders/{order_id} — scope orders:read. Test orders (id >= 2000000000) are returned for 24 hours. */
  async getOrder(orderId, opts) { return this.request('GET', `/orders/${pathId(orderId, 'order_id')}`, opts); }
  /**
   * POST /orders — scope orders:write.
   *
   * WARNING: with a live key this creates a REAL order. A call center phones the customer and a courier delivers.
   * Use it only for a real customer who asked to order, with their correct phone number.
   * Never send test, sample or fake orders: the account gets blocked. To test an integration use a
   * test key (`bsk_test_...`): every validation runs but nothing is created.
   *
   * An Idempotency-Key is always sent (generated if you do not pass one), so retries never create duplicates.
   * Pass your own stable key (e.g. your lead id) to make retries across process restarts safe too.
   * A replay returns HTTP 200 and the SDK sets `replayed: true` on the result.
   */
  async createOrder(body, { idempotencyKey, ...opts } = {}) {
    for (const f of ['link_id', 'phone']) {
      if (body?.[f] === undefined || body?.[f] === null || body?.[f] === '') {
        throw new InvalidRequestError(`${f} is required`, { code: 'invalid_request', details: [{ field: f, message: 'is required' }] });
      }
    }
    const key = idempotencyKey ?? crypto.randomUUID();
    if (typeof key !== 'string' || !IDEMPOTENCY_KEY_RE.test(key)) {
      throw new InvalidRequestError('Idempotency-Key must be 1-128 characters: A-Z a-z 0-9 . _ : -',
        { code: 'invalid_request', details: [{ field: 'Idempotency-Key', message: 'invalid format' }] });
    }
    return this.request('POST', '/orders', { ...opts, body, retry: opts.retry ?? true, headers: { ...opts.headers, 'Idempotency-Key': key } });
  }
  /** GET /orders/{order_id}/sale-chance — scope insights:read */
  async getOrderSaleChance(orderId, opts) { return this.request('GET', `/orders/${pathId(orderId, 'order_id')}/sale-chance`, opts); }

  // ─── Sandbox (test keys only) ─────────────────────────────
  /**
   * POST /sandbox/orders/{order_id}/status — scope orders:write, TEST KEY ONLY.
   * Changes an in-memory test order and sends a signed test `order.status_changed` event to your active
   * webhooks/postbacks; resolves to `{ order, previous_status, webhooks }`. Nothing is stored.
   * With a live key it rejects with PermissionDeniedError (`test_mode_only`) without sending a request.
   * @param {number|string} orderId test order id (>= 2000000000)
   * @param {'processing'|'callback'|'confirmed'|'packed'|'shipping'|'delivered'|'returned'|'cancelled'} status
   */
  async setTestOrderStatus(orderId, status, opts) {
    if (!this.isTestMode()) {
      throw new PermissionDeniedError('setTestOrderStatus works only with a test key (bsk_test_...).', { code: 'test_mode_only' });
    }
    return this.request('POST', `/sandbox/orders/${pathId(orderId, 'order_id')}/status`, { ...opts, body: { status } });
  }

  // ─── Stats & events ───────────────────────────────────────
  /** GET /stats — scope stats:read. group_by: day | offer | link; dates are Asia/Tashkent. */
  getStats(params = {}, opts) { return this.request('GET', '/stats', { ...opts, query: params }); }
  /** GET /events — scope events:read. Cursor-based: pass meta.next_cursor as `after`. */
  listEvents(params = {}, opts) { return this.request('GET', '/events', { ...opts, query: params }); }

  // ─── AI manager ───────────────────────────────────────────
  /** GET /insights — scope insights:read */
  getInsights(opts) { return this.request('GET', '/insights', opts); }

  // ─── Meta ads ─────────────────────────────────────────────
  /** GET /ads/status — scope ads:read */
  getAdsStatus(opts) { return this.request('GET', '/ads/status', opts); }
  /** GET /ads/campaigns — scope ads:read. period: 7d | 30d | 90d */
  listCampaigns(params = {}, opts) { return this.request('GET', '/ads/campaigns', { ...opts, query: params }); }
  /** POST /ads/campaigns/{campaign_id}/pause — scope ads:write. Immediate. */
  async pauseCampaign(campaignId, opts) { return this.request('POST', `/ads/campaigns/${pathId(campaignId, 'campaign_id')}/pause`, opts); }
  /** POST /ads/campaigns/{campaign_id}/resume — scope ads:write. Returns 202 + action pending_confirmation (partner confirms). */
  async resumeCampaign(campaignId, opts) { return this.request('POST', `/ads/campaigns/${pathId(campaignId, 'campaign_id')}/resume`, opts); }
  /** POST /ads/campaigns/{campaign_id}/budget — scope ads:write. Body: { daily_budget, unit?: 'UZS' | 'ACCOUNT' }. Needs partner confirmation. */
  async changeCampaignBudget(campaignId, body, opts) { return this.request('POST', `/ads/campaigns/${pathId(campaignId, 'campaign_id')}/budget`, { ...opts, body }); }
  /** GET /actions/{action_id} — scope ads:read */
  async getAction(actionId, opts) { return this.request('GET', `/actions/${pathId(actionId, 'action_id')}`, opts); }

  // ─── Webhooks / postbacks ─────────────────────────────────
  /** GET /webhooks — scope webhooks:manage */
  listWebhooks(opts) { return this.request('GET', '/webhooks', opts); }
  /** POST /webhooks — scope webhooks:manage. Body: { url, kind?: 'json' | 'postback', events?, description? }. `data.secret` is returned once. */
  createWebhook(body, opts) { return this.request('POST', '/webhooks', { ...opts, body }); }
  /** PATCH /webhooks/{webhook_id} — scope webhooks:manage. Body: { url?, events?, description?, is_active? } */
  async updateWebhook(webhookId, body, opts) { return this.request('PATCH', `/webhooks/${pathId(webhookId, 'webhook_id')}`, { ...opts, body }); }
  /** DELETE /webhooks/{webhook_id} — scope webhooks:manage */
  async deleteWebhook(webhookId, opts) { return this.request('DELETE', `/webhooks/${pathId(webhookId, 'webhook_id')}`, opts); }
  /** POST /webhooks/{webhook_id}/test — scope webhooks:manage. Sends a sample event now. */
  async testWebhook(webhookId, opts) { return this.request('POST', `/webhooks/${pathId(webhookId, 'webhook_id')}/test`, opts); }
  /** GET /webhooks/{webhook_id}/deliveries — scope webhooks:manage */
  async listWebhookDeliveries(webhookId, params = {}, opts) { return this.request('GET', `/webhooks/${pathId(webhookId, 'webhook_id')}/deliveries`, { ...opts, query: params }); }

  // ─── Reference ────────────────────────────────────────────
  /** GET /reference — enums, scopes, statuses and business rules (no scope needed). */
  getReference(opts) { return this.request('GET', '/reference', opts); }

  // ─── Pagination helpers ───────────────────────────────────
  /** Iterate all items of a page-based list: 'listOffers' | 'listLinks' | 'listOrders'. */
  async *paginate(method, params = {}, opts) {
    if (!['listOffers', 'listLinks', 'listOrders'].includes(method)) throw new InvalidRequestError(`paginate: unsupported method ${method}`, { code: 'invalid_request' });
    let page = params.page ?? 1;
    for (;;) {
      const r = await this[method]({ ...params, page, limit: params.limit ?? 100 }, opts);
      for (const item of r.data || []) yield item;
      const totalPages = r.meta?.total_pages ?? 0;
      if (!r.data?.length || page >= totalPages) return;
      page += 1;
    }
  }
  /** Async iterator over all offers matching the filters. */
  iterOffers(params, opts) { return this.paginate('listOffers', params, opts); }
  /** Async iterator over all your links. */
  iterLinks(params, opts) { return this.paginate('listLinks', params, opts); }
  /** Async iterator over all orders matching the filters. */
  iterOrders(params, opts) { return this.paginate('listOrders', params, opts); }
  /**
   * Async iterator over events after a cursor (`after`, default 0). Stops when `has_more` is false.
   * Save the last `event.id` you processed and pass it as `after` next time.
   */
  async *iterEvents(params = {}, opts) {
    let after = params.after ?? 0;
    for (;;) {
      const r = await this.listEvents({ ...params, after }, opts);
      for (const ev of r.data || []) yield ev;
      const next = r.meta?.next_cursor;
      if (!r.meta?.has_more || next === undefined || next === after) return;
      after = next;
    }
  }
}

// ─── Webhook signature ─────────────────────────────────────────────────
function toBuffer(raw) {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  if (typeof raw === 'string') return Buffer.from(raw, 'utf8');
  throw new TypeError('rawBody must be the raw request body (string, Buffer or Uint8Array), not parsed JSON');
}

function parseSignatureHeader(header) {
  const out = { t: undefined, v1: [] };
  if (typeof header !== 'string') return out;
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === 't') out.t = v;
    else if (k === 'v1') out.v1.push(v);
  }
  return out;
}

/**
 * Verify `X-Birinchishop-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 * Rejects timestamps older/newer than `toleranceSec` (default 300 s).
 * @returns {boolean}
 */
function verifyWebhookSignature(rawBody, header, secret, { toleranceSec = 300, now } = {}) {
  if (!secret) throw new TypeError('secret is required');
  const { t, v1 } = parseSignatureHeader(header);
  if (!t || !/^\d+$/.test(t) || !v1.length) return false;
  const nowSec = now !== undefined ? Number(now) : Date.now() / 1000;
  if (Math.abs(nowSec - Number(t)) > toleranceSec) return false;
  const body = toBuffer(rawBody);
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(body).digest();
  return v1.some((sig) => {
    if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
    return crypto.timingSafeEqual(expected, Buffer.from(sig, 'hex'));
  });
}

/**
 * Verify the signature and return the parsed event `{ id, type, api_version, created_at, data, test? }`.
 * Throws BirinchishopSignatureError if the signature is invalid or too old, SyntaxError if the (correctly
 * signed) body is not JSON and TypeError if it is not a JSON object.
 * Delivery is guaranteed with retries; pass the event to `WebhookEventGuard` to process every change exactly once.
 * Test events (sent for a test key) have `test: true` and the header `X-Birinchishop-Test: true`.
 */
function constructWebhookEvent(rawBody, header, secret, options) {
  if (!verifyWebhookSignature(rawBody, header, secret, options)) {
    throw new BirinchishopSignatureError('Invalid or expired X-Birinchishop-Signature');
  }
  const event = JSON.parse(toBuffer(rawBody).toString('utf8'));
  if (event === null || typeof event !== 'object' || Array.isArray(event)) throw new TypeError('Webhook body is not a JSON object');
  return event;
}

/**
 * Exactly-once processing for webhook events. Delivery is guaranteed with retries, so an event can be delivered
 * again after a network error and two events about one order can overtake each other. `accept(event)` returns
 * `true` once per event id and never for an older state of an order that was already processed.
 *
 *   const guard = new WebhookEventGuard();
 *   if (guard.accept(event)) handle(event);   // then always answer 2xx
 *
 * In-memory LRU by default. For several processes pass `claim(key)`: it must atomically record the key in shared
 * storage and return false if it already existed (e.g. Redis `SET key 1 NX EX 604800`); it may return a Promise —
 * then use `await guard.acceptAsync(event)`.
 */
class WebhookEventGuard {
  /** @param {{ maxEvents?: number, claim?: (key: string) => boolean | Promise<boolean> }} [options] */
  constructor(options = {}) {
    const max = options.maxEvents === undefined ? 10000 : Number(options.maxEvents);
    if (!Number.isInteger(max) || max < 1) throw new RangeError('maxEvents must be an integer >= 1');
    this._max = max;
    this._claim = typeof options.claim === 'function' ? options.claim : null;
    this._seen = new Map();
    this._latest = new Map();
  }

  _parts(event) {
    const e = event && typeof event === 'object' ? event : {};
    const data = e.data && typeof e.data === 'object' ? e.data : {};
    const order = data.order && typeof data.order === 'object' ? data.order : {};
    const rawId = order.id !== undefined && order.id !== null ? order.id : data.order_id;
    return { id: e.id ? String(e.id) : '', orderId: rawId === undefined || rawId === null ? '' : String(rawId), at: e.created_at ? String(e.created_at) : '' };
  }

  _touch(map, key, value) {
    map.delete(key);
    map.set(key, value);
    while (map.size > this._max) map.delete(map.keys().next().value);
  }

  _fresh(p) {
    if (!p.orderId || !p.at) return true;
    const last = this._latest.get(p.orderId);
    if (last !== undefined && p.at < last) return false;
    this._touch(this._latest, p.orderId, p.at);
    return true;
  }

  /** @returns {boolean} true if the event is new and not outdated */
  accept(event) {
    const p = this._parts(event);
    if (!p.id) return true;
    if (this._claim) {
      if (!this._claim(`evt:${p.id}`)) return false;
    } else {
      if (this._seen.has(p.id)) { this._touch(this._seen, p.id, 1); return false; }
      this._touch(this._seen, p.id, 1);
    }
    return this._fresh(p);
  }

  /** Same as accept() for an async `claim` (shared storage). @returns {Promise<boolean>} */
  async acceptAsync(event) {
    const p = this._parts(event);
    if (!p.id) return true;
    if (this._claim) {
      if (!(await this._claim(`evt:${p.id}`))) return false;
      return this._fresh(p);
    }
    return this.accept(event);
  }
}

/**
 * Fill a link's `tracking_url_template` with your tracker values.
 * Placeholders you do not pass (e.g. unused sub3..sub5) are removed from the URL.
 * @param {string} template e.g. link.tracking_url_template
 * @param {{ click_id?: string, sub1?: string, sub2?: string, sub3?: string, sub4?: string, sub5?: string }} values
 */
function fillTrackingUrl(template, values = {}) {
  const [base, query = ''] = String(template).split('?');
  // Values are URL-encoded, but `{` and `}` are kept so tracker macros like {clickid} / {subid} still work.
  const enc = (v) => encodeURIComponent(String(v)).replace(/%7B/gi, '{').replace(/%7D/gi, '}');
  const parts = [];
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const m = /^([^=]+)=\{([a-z0-9_]+)\}$/.exec(pair);
    if (!m) { parts.push(pair); continue; }
    const val = values[m[2]];
    if (val !== undefined && val !== null && val !== '') parts.push(`${m[1]}=${enc(val)}`);
  }
  return parts.length ? `${base}?${parts.join('&')}` : base;
}

module.exports = {
  Birinchishop,
  default: Birinchishop,
  BirinchishopError,
  BirinchishopSignatureError,
  InvalidRequestError,
  AuthenticationError,
  PermissionDeniedError,
  NotFoundError,
  ConflictError,
  RateLimitError,
  ServerError,
  NetworkError,
  verifyWebhookSignature,
  constructWebhookEvent,
  WebhookEventGuard,
  fillTrackingUrl,
  SIGNATURE_HEADER,
  TEST_HEADER,
  LIVE_KEY_PREFIX,
  TEST_KEY_PREFIX,
  TEST_ID_BASE,
  VERSION,
  API_VERSION,
  DEFAULT_BASE_URL,
  ORDER_STATUSES,
  CONVERSION_STATUSES,
  PAYOUT_STATUSES,
  EVENT_TYPES,
  OFFER_SORTS,
  SCOPES,
  POSTBACK_MACROS,
};
