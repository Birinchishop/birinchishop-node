// Type definitions for the Birinchi Shop Partner API v1 (api_version 2026-10-23).
// Field names match https://birinchishop.uz/api/v1/openapi.json exactly.

export type Currency = 'UZS';
export type OrderStatus = 'new' | 'processing' | 'callback' | 'confirmed' | 'packed' | 'shipping' | 'delivered' | 'returned' | 'cancelled';
export type ConversionStatus = 'lead' | 'approved' | 'sale' | 'rejected';
export type PayoutStatus = 'pending' | 'earned' | 'under_review' | 'none';
export type EventType = 'order.created' | 'order.status_changed';
export type OfferSort = 'recommended' | 'newest' | 'best_selling' | 'highest_payout' | 'highest_stock' | 'highest_lead_bonus';
export type Lang = 'uz' | 'ru' | 'en';
export type Scope = 'account:read' | 'offers:read' | 'links:read' | 'links:write' | 'orders:read' | 'orders:write'
  | 'stats:read' | 'events:read' | 'webhooks:manage' | 'insights:read' | 'ads:read' | 'ads:write';

export interface PageMeta { page: number; limit: number; total: number; total_pages: number; [k: string]: unknown }
export interface Envelope<T, M = undefined> { data: T; meta?: M; request_id: string }
export interface ListEnvelope<T> extends Envelope<T[], PageMeta> {}

export interface Account {
  id: number;
  name: string;
  status: string;
  /** Withdrawable balance, UZS. */
  balance: number;
  /** Amount in pending withdrawals, UZS. */
  balance_frozen: number;
  min_withdrawal: number;
  currency: Currency;
  created_at: string;
  api_key: { name: string; scopes: Scope[]; expires_at: string | null };
}

export interface Offer {
  id: number;
  name: string;
  /** Price the end customer pays (UZS), excluding the delivery fee. */
  customer_price: number;
  customer_price_is_minimum: boolean;
  /** Partner earnings per DELIVERED order (UZS). */
  payout: number;
  payout_is_minimum: boolean;
  /** Extra per accepted lead (UZS), 0 if none. */
  lead_bonus: number;
  currency: Currency;
  in_stock: boolean;
  stock: number;
  /** Delivered / finished orders, last 60 days. null = not enough data. */
  sale_rate_percent: number | null;
  sale_rate_tier: 'good' | 'normal' | 'low' | null;
  /** after_delivery = cash on delivery. */
  payment_type: string;
  image_url: string | null;
  video_url: string | null;
  has_variants: boolean;
  created_at: string;
}

export interface OfferVariant {
  id: number;
  name: string;
  customer_price: number;
  payout: number;
  in_stock: boolean;
  image_url: string | null;
  types: Array<{ id: number; name: string; in_stock: boolean }>;
}

export interface OfferDetail extends Offer {
  description: string;
  images: string[];
  variants: OfferVariant[];
  my_links: Link[];
}

export interface Link {
  id: number;
  name: string;
  offer_id: number;
  offer_name: string | null;
  offer_active: boolean | null;
  /** Public landing page with the order form. Use in ads. */
  url: string;
  /** url with click_id and sub1..sub5 placeholders; values are stored on the order and returned in postbacks. */
  tracking_url_template: string;
  clicks: number;
  orders?: number;
  delivered?: number;
  created_at: string;
}

export interface Tracking {
  click_id: string | null;
  sub1: string | null; sub2: string | null; sub3: string | null; sub4: string | null; sub5: string | null;
  external_id: string | null;
}

export interface Order {
  id: number;
  status: OrderStatus;
  conversion_status: ConversionStatus;
  created_at: string;
  updated_at: string;
  offer: { id: number; name: string | null };
  link: { id: number; name: string | null } | null;
  variant: { id: number; name: string | null; type_id: number | null; type_name: string | null } | null;
  customer: { name: string; phone_masked: string; region: string | null };
  customer_price: number;
  payout: number;
  payout_status: PayoutStatus;
  currency: Currency;
  delivery_date: string | null;
  operator_note: string | null;
  courier_note: string | null;
  source: 'api' | 'panel' | 'link' | 'landing' | 'meta_ads';
  sale_chance_percent: number | null;
  tracking: Tracking | null;
}

export interface OrderCreate {
  /** Your link; determines the offer. */
  link_id: number;
  /** Uzbekistan mobile: +998XXXXXXXXX (other common formats are normalized). */
  phone: string;
  /** Customer name, max 100. */
  name?: string;
  region?: string;
  /** Defaults to the first in-stock variant. */
  variant_id?: number;
  variant_type_id?: number;
  /** Your own id for this order, max 128. */
  external_id?: string;
  click_id?: string;
  sub1?: string; sub2?: string; sub3?: string; sub4?: string; sub5?: string;
}

export interface SaleChance {
  order_id: number;
  percent: number;
  level: 'high' | 'mid' | 'low';
  final: boolean;
  factors: Array<{ factor: 'final' | 'offer' | 'stage' | 'history' | 'no_history' | 'open_orders' | 'dubl' | 'cpa_rejected'; [k: string]: unknown }>;
  computed_at: string;
}

export interface StatsRow {
  date?: string;
  offer_id?: number;
  offer_name?: string | null;
  link_id?: number | null;
  link_name?: string | null;
  orders: number;
  approved: number;
  delivered: number;
  rejected: number;
  pending: number;
  approval_rate_percent: number;
  delivery_rate_percent: number;
  /** Payout of delivered orders, UZS. */
  earned: number;
  /** Payout of still-open orders, UZS. */
  potential_earnings: number;
  clicks?: number | null;
  unique_clicks?: number | null;
}
export interface StatsMeta {
  group_by: 'day' | 'offer' | 'link';
  date_from: string;
  date_to: string;
  timezone: string;
  currency: Currency;
  totals: Record<string, number | null>;
  clicks_since: string | null;
  [k: string]: unknown;
}

export interface Event {
  id: number;
  type: EventType;
  created_at: string;
  order_id: number;
  status: OrderStatus;
  previous_status: OrderStatus | null;
  conversion_status: ConversionStatus;
  order?: Order | null;
}

export interface Insights {
  day: string;
  yesterday: Record<string, unknown>;
  week: Record<string, unknown>;
  pending: Record<string, unknown>;
  balance: Record<string, unknown>;
  my_offers: Array<Record<string, unknown>>;
  suggested_offers: Array<Record<string, unknown>>;
  campaigns: Array<Record<string, unknown>>;
  recommendations: Array<{
    type: 'losing_campaign' | 'campaign_problem' | 'stock_out' | 'stock_low' | 'low_sale_offer' | 'try_offers' | 'slowdown' | 'can_withdraw';
    priority: number;
    hint: string | null;
    [k: string]: unknown;
  }>;
  morning_brief: { date: string; text: string } | null;
}

export interface Campaign {
  id: number;
  name: string;
  status: 'draft' | 'active' | 'paused' | 'archived';
  offer_name: string | null;
  /** In the ad account currency. */
  daily_budget: number | null;
  delivery_status: string | null;
  problem: string | null;
  paused_reason: string | null;
  stats: {
    spend_uzs: number | null;
    spend_today_uzs: number | null;
    orders: number | null;
    approved: number | null;
    delivered: number | null;
    cost_per_order_uzs: number | null;
    cost_per_delivered_uzs: number | null;
    net_profit_uzs: number | null;
    likely_revenue_uzs: number | null;
  } | null;
}

export interface Action {
  id: number;
  kind: 'resume_campaign' | 'change_budget' | 'pause_campaign' | 'launch_campaign' | 'create_lead_form' | 'change_creative';
  status: 'pending_confirmation' | 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired';
  campaign_id: number | null;
  title: string | null;
  details: Array<{ label: string; value: string }>;
  result: string | null;
  expires_at: string;
  created_at: string;
  decided_at: string | null;
  /** Only in the 202 response. */
  confirmation?: Record<string, unknown>;
}

export interface Webhook {
  id: number;
  kind: 'json' | 'postback';
  url: string;
  events: EventType[];
  description: string | null;
  is_active: boolean;
  disabled_reason: string | null;
  consecutive_failures: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  created_at: string;
}
export interface WebhookCreate {
  kind?: 'json' | 'postback';
  /** json: your HTTPS endpoint. postback: tracker URL with {macros}. */
  url: string;
  events?: EventType[];
  description?: string;
}
export interface WebhookUpdate { url?: string; events?: EventType[]; description?: string; is_active?: boolean }

/** Signed JSON webhook body. */
export interface WebhookEvent {
  id: string;
  type: EventType;
  api_version: string;
  created_at: string;
  data: Event;
  test?: boolean;
}

export interface ListOffersParams {
  search?: string;
  sort?: OfferSort;
  in_stock_only?: boolean;
  min_sale_rate?: number;
  min_payout?: number;
  /** Comma-separated ids or an array (max 100). */
  ids?: string | number[];
  lang?: Lang;
  page?: number;
  limit?: number;
}
export interface ListLinksParams { offer_id?: number; page?: number; limit?: number }
export interface ListOrdersParams {
  status?: OrderStatus;
  conversion_status?: ConversionStatus;
  /** YYYY-MM-DD, Asia/Tashkent */
  date_from?: string;
  date_to?: string;
  /** ISO 8601 date-time */
  updated_since?: string | Date;
  link_id?: number;
  offer_id?: number;
  click_id?: string;
  external_id?: string;
  page?: number;
  limit?: number;
}
export interface StatsParams { group_by?: 'day' | 'offer' | 'link'; date_from?: string; date_to?: string; link_id?: number; offer_id?: number }
export interface ListEventsParams { after?: number; type?: EventType; include_order?: boolean; limit?: number }
export interface ListCampaignsParams { period?: '7d' | '30d' | '90d'; include_archived?: boolean }

export interface RequestOptions {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Override automatic retry (default: GET requests and createOrder are retried). */
  retry?: boolean;
}
export interface CreateOrderOptions extends RequestOptions {
  /** Same key on retry => the same order is returned, never a duplicate. Default: a random UUID per call. */
  idempotencyKey?: string;
}

export interface ClientOptions {
  /** `bsk_live_...` key. Default: process.env.BSK_KEY. */
  apiKey?: string;
  /** Default https://birinchishop.uz/api/v1 */
  baseUrl?: string;
  /** Default 30000 */
  timeoutMs?: number;
  /** Retries for 429 rate_limited, 5xx and network errors. Default 2. */
  maxRetries?: number;
  fetch?: typeof fetch;
  userAgent?: string;
  /** The key is a server-side secret. Only for trusted environments (e.g. Electron main). */
  dangerouslyAllowBrowser?: boolean;
}

export declare class BirinchishopError extends Error {
  /** HTTP status; 0 for network/timeout errors. */
  status: number;
  /** Stable machine-readable code, e.g. duplicate_order, insufficient_scope, rate_limited. */
  code: string;
  details?: Array<Record<string, unknown>>;
  requestId?: string;
  /** Seconds to wait (429). */
  retryAfter?: number;
  body?: unknown;
}
export declare class BirinchishopSignatureError extends Error {}

export declare class Birinchishop {
  constructor(options?: ClientOptions);
  readonly baseUrl: string;
  request<T = unknown>(method: string, path: string, opts?: RequestOptions & { query?: Record<string, unknown>; body?: unknown }): Promise<T>;

  getAccount(opts?: RequestOptions): Promise<Envelope<Account>>;

  listOffers(params?: ListOffersParams, opts?: RequestOptions): Promise<ListEnvelope<Offer>>;
  getOffer(offerId: number, params?: { lang?: Lang }, opts?: RequestOptions): Promise<Envelope<OfferDetail>>;

  listLinks(params?: ListLinksParams, opts?: RequestOptions): Promise<ListEnvelope<Link>>;
  getLink(linkId: number, opts?: RequestOptions): Promise<Envelope<Link>>;
  createLink(body: { offer_id: number; name?: string }, opts?: RequestOptions): Promise<Envelope<Link>>;

  listOrders(params?: ListOrdersParams, opts?: RequestOptions): Promise<ListEnvelope<Order>>;
  getOrder(orderId: number, opts?: RequestOptions): Promise<Envelope<Order>>;
  /**
   * Submit a REAL customer order (lead). A call center phones the customer and a courier delivers.
   * Only for a real customer who asked to order. Never send test, sample or fake orders — the account gets blocked.
   * Requires scope orders:write and an account with at least 3 delivered orders (or admin approval).
   */
  createOrder(body: OrderCreate, opts?: CreateOrderOptions): Promise<Envelope<Order> & { replayed?: true }>;
  getOrderSaleChance(orderId: number, opts?: RequestOptions): Promise<Envelope<SaleChance>>;

  getStats(params?: StatsParams, opts?: RequestOptions): Promise<Envelope<StatsRow[], StatsMeta>>;
  listEvents(params?: ListEventsParams, opts?: RequestOptions): Promise<Envelope<Event[], { next_cursor: number; has_more: boolean }>>;

  getInsights(opts?: RequestOptions): Promise<Envelope<Insights>>;

  getAdsStatus(opts?: RequestOptions): Promise<Envelope<Record<string, unknown>>>;
  listCampaigns(params?: ListCampaignsParams, opts?: RequestOptions): Promise<Envelope<Campaign[]>>;
  pauseCampaign(campaignId: number, opts?: RequestOptions): Promise<Envelope<{ id: number; status: 'paused'; changed: boolean }>>;
  resumeCampaign(campaignId: number, opts?: RequestOptions): Promise<Envelope<Action>>;
  changeCampaignBudget(campaignId: number, body: { daily_budget: number; unit?: 'UZS' | 'ACCOUNT' }, opts?: RequestOptions): Promise<Envelope<Action>>;
  getAction(actionId: number, opts?: RequestOptions): Promise<Envelope<Action>>;

  listWebhooks(opts?: RequestOptions): Promise<Envelope<Webhook[]>>;
  createWebhook(body: WebhookCreate, opts?: RequestOptions): Promise<Envelope<Webhook & { secret?: string }>>;
  updateWebhook(webhookId: number, body: WebhookUpdate, opts?: RequestOptions): Promise<Envelope<Webhook>>;
  deleteWebhook(webhookId: number, opts?: RequestOptions): Promise<Envelope<Record<string, unknown>>>;
  testWebhook(webhookId: number, opts?: RequestOptions): Promise<Envelope<Record<string, unknown>>>;
  listWebhookDeliveries(webhookId: number, params?: { limit?: number }, opts?: RequestOptions): Promise<Envelope<Array<Record<string, unknown>>>>;

  getReference(opts?: RequestOptions): Promise<Envelope<Record<string, unknown>>>;

  paginate(method: 'listOffers', params?: ListOffersParams, opts?: RequestOptions): AsyncGenerator<Offer>;
  paginate(method: 'listLinks', params?: ListLinksParams, opts?: RequestOptions): AsyncGenerator<Link>;
  paginate(method: 'listOrders', params?: ListOrdersParams, opts?: RequestOptions): AsyncGenerator<Order>;
  iterOffers(params?: ListOffersParams, opts?: RequestOptions): AsyncGenerator<Offer>;
  iterLinks(params?: ListLinksParams, opts?: RequestOptions): AsyncGenerator<Link>;
  iterOrders(params?: ListOrdersParams, opts?: RequestOptions): AsyncGenerator<Order>;
  iterEvents(params?: ListEventsParams, opts?: RequestOptions): AsyncGenerator<Event>;
}

export declare function verifyWebhookSignature(
  rawBody: string | Uint8Array,
  header: string | undefined | null,
  secret: string,
  options?: { toleranceSec?: number; now?: number },
): boolean;
export declare function constructWebhookEvent(
  rawBody: string | Uint8Array,
  header: string | undefined | null,
  secret: string,
  options?: { toleranceSec?: number; now?: number },
): WebhookEvent;
export declare function fillTrackingUrl(
  template: string,
  values?: Partial<Record<'click_id' | 'sub1' | 'sub2' | 'sub3' | 'sub4' | 'sub5', string | number>>,
): string;

export declare const SIGNATURE_HEADER: 'x-birinchishop-signature';
export declare const VERSION: string;
export declare const API_VERSION: string;
export declare const DEFAULT_BASE_URL: string;
export declare const ORDER_STATUSES: readonly OrderStatus[];
export declare const CONVERSION_STATUSES: readonly ConversionStatus[];
export declare const PAYOUT_STATUSES: readonly PayoutStatus[];
export declare const EVENT_TYPES: readonly EventType[];
export declare const OFFER_SORTS: readonly OfferSort[];
export declare const SCOPES: readonly Scope[];
export declare const POSTBACK_MACROS: readonly string[];

export default Birinchishop;
