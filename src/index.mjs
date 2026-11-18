// ESM entry: re-exports the CommonJS implementation so both `import` and `require` share one copy.
import cjs from './index.cjs';

export const {
  Birinchishop,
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
} = cjs;

export default Birinchishop;
