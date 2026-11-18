'use strict';
// Official Node.js client for the Birinchi Shop Partner API (v1).
// Docs: https://birinchishop.uz/api/v1/docs  OpenAPI: https://birinchishop.uz/api/v1/openapi.json
// No dependencies: uses the global fetch of Node.js 18+ and node:crypto.

const crypto = require('node:crypto');

const VERSION = '0.1.0';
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
  'conversion_status', 'payout', 'customer_price', 'currency', 'offer_id', 'link_id', 'event', 'event_id', 'timestamp']);
const SIGNATURE_HEADER = 'x-birinchishop-signature';

/** Error returned by the API (`{ error: { code, message, details }, request_id }`) or raised by the client. */
class BirinchishopError extends Error {
  constructor(message, { status = 0, code = 'unknown_error', details, requestId, retryAfter, body, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'BirinchishopError';
    this.status = status;          // HTTP status, 0 for network/timeout errors
    this.code = code;              // stable machine-readable code: branch on this, not on message
    this.details = details;        // e.g. [{ field, message }] for invalid_request
    this.requestId = requestId;    // send to support if an error repeats
    this.retryAfter = retryAfter;  // seconds, from Retry-After / RateLimit-Reset (429)
    this.body = body;
  }
}

class BirinchishopSignatureError extends Error {
  constructor(message) { super(message); this.name = 'BirinchishopSignatureError'; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toQuery(params) {
  if (!params) return '';
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) qs.set(k, v.join(','));
    else if (v instanceof Date) qs.set(k, v.toISOString());
    else qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

function pathId(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new BirinchishopError(`${name} must be a positive integer`, { code: 'invalid_request' });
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
   * @param {string} [options.apiKey] API key `bsk_live_...` (default: process.env.BSK_KEY)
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
    this.apiKey = options.apiKey ?? env.BSK_KEY;
    if (!this.apiKey) throw new BirinchishopError('API key is required: pass { apiKey } or set BSK_KEY.', { code: 'missing_api_key' });
    this.baseUrl = String(options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.maxRetries = options.maxRetries ?? 2;
    this._fetch = options.fetch ?? globalThis.fetch;
    if (typeof this._fetch !== 'function') throw new BirinchishopError('fetch is not available: use Node.js 18+ or pass { fetch }.', { code: 'fetch_unavailable' });
    this.userAgent = `birinchishop-node/${VERSION}${options.userAgent ? ` ${options.userAgent}` : ''}`;
  }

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
        if (signal?.aborted) throw new BirinchishopError('Request aborted', { code: 'aborted', cause: e });
        const timedOut = ctrl.signal.aborted;
        if (canRetry && attempt < this.maxRetries) { await sleep(this._backoff(attempt)); continue; }
        throw new BirinchishopError(timedOut ? `Request timed out after ${this.timeoutMs} ms` : `Network error: ${e.message}`,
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
      const e = new BirinchishopError(err?.message || `HTTP ${res.status}`, {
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
  /** POST /links — scope links:write. Body: { offer_id, name? }. Check offer.my_links first to avoid duplicates. */
  createLink(body, opts) { return this.request('POST', '/links', { ...opts, body }); }

  // ─── Orders ────────────────────────────────────────────────
  /** GET /orders — scope orders:read. Paginated. */
  listOrders(params = {}, opts) { return this.request('GET', '/orders', { ...opts, query: params }); }
  /** GET /orders/{order_id} — scope orders:read */
  async getOrder(orderId, opts) { return this.request('GET', `/orders/${pathId(orderId, 'order_id')}`, opts); }
  /**
   * POST /orders — scope orders:write.
   *
   * WARNING: this creates a REAL order. A call center phones the customer and a courier delivers.
   * Use it only for a real customer who asked to order, with their correct phone number.
   * Never send test, sample or fake orders: the account gets blocked.
   *
   * An Idempotency-Key is always sent (generated if you do not pass one), so retries never create duplicates.
   * Pass your own stable key (e.g. your lead id) to make retries across process restarts safe too.
   * A replay returns HTTP 200 and the SDK sets `replayed: true` on the result.
   */
  createOrder(body, { idempotencyKey, ...opts } = {}) {
    const key = idempotencyKey ?? crypto.randomUUID();
    return this.request('POST', '/orders', { ...opts, body, retry: opts.retry ?? true, headers: { ...opts.headers, 'Idempotency-Key': key } });
  }
  /** GET /orders/{order_id}/sale-chance — scope insights:read */
  async getOrderSaleChance(orderId, opts) { return this.request('GET', `/orders/${pathId(orderId, 'order_id')}/sale-chance`, opts); }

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
    if (!['listOffers', 'listLinks', 'listOrders'].includes(method)) throw new BirinchishopError(`paginate: unsupported method ${method}`, { code: 'invalid_request' });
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
 * Verify the signature and return the parsed event `{ id, type, api_version, created_at, data }`.
 * Throws BirinchishopSignatureError if the signature is invalid or too old.
 * Events may arrive twice or out of order: deduplicate by `event.id`.
 */
function constructWebhookEvent(rawBody, header, secret, options) {
  if (!verifyWebhookSignature(rawBody, header, secret, options)) {
    throw new BirinchishopSignatureError('Invalid or expired X-Birinchishop-Signature');
  }
  return JSON.parse(toBuffer(rawBody).toString('utf8'));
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
  verifyWebhookSignature,
  constructWebhookEvent,
  fillTrackingUrl,
  SIGNATURE_HEADER,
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
