# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-12

First stable release. The public interface is now covered by Semantic Versioning: no breaking changes without a
new major version. Code written for 0.x keeps working unchanged.

### Added

- `WebhookEventGuard` - exactly-once webhook processing: `guard.accept(event)` is `true` once per event and never
  for an outdated state of an order. In-memory by default; pass `claim` to share state between processes (Redis, SQL).
- Releases are built and published by GitHub Actions with npm provenance (signed build attestation).

## [0.2.0] - 2026-11-20

Feature parity with the official PHP SDK. API version `2026-10-23`. Code written for 0.1.x keeps working.

### Added

- Test mode (sandbox) support: `isTestMode()` for `bsk_test_` keys and `setTestOrderStatus(orderId, status)`
  (`POST /sandbox/orders/{order_id}/status`). With a live key it rejects with `test_mode_only` without sending a request.
- Constants `TEST_KEY_PREFIX`, `LIVE_KEY_PREFIX`, `TEST_ID_BASE` and `TEST_HEADER` (`x-birinchishop-test`).
- Postback macros `payout_earned` (payout on `sale`, `0` otherwise) and `test` (`1` for test events) in `POSTBACK_MACROS`,
  and a `PostbackMacro` type.
- Error subclasses grouped by HTTP status, all extending `BirinchishopError`: `InvalidRequestError`, `AuthenticationError`,
  `PermissionDeniedError`, `NotFoundError`, `ConflictError`, `RateLimitError`, `ServerError`, `NetworkError`.
- Types: `Order.test`, `Order.live_orders_allowed`, `Link.test`, `Account.api_key.mode`, `TestOrderStatus`,
  `TestOrderStatusResult`, `KeyMode`; `apiKey`, `userAgent`, `timeoutMs`, `maxRetries` on the client.
- README: test mode, postbacks, error classes, retries and development sections; this changelog.

### Changed

- `createOrder` checks `link_id`, `phone` and the `Idempotency-Key` format (`A-Z a-z 0-9 . _ : -`, 1-128 characters)
  before sending; it rejects with `InvalidRequestError` (`invalid_request`) instead of making a request the API would refuse.
- Path ids accept integers or digit-only strings up to 2147483647 (e.g. `'1e3'` or `' 3'` are now refused client-side).
- `Date` values for `date_from` / `date_to` are sent as Asia/Tashkent `YYYY-MM-DD` (was a full ISO timestamp, which the API rejects).
- `constructWebhookEvent` throws `TypeError` when a correctly signed body is valid JSON but not an object.
- The API key is trimmed; a blank key is `missing_api_key`.

## [0.1.0] - 2026-11-19

First public release: every REST endpoint of the Partner API v1, retries with an `Idempotency-Key` on
`createOrder`, pagination helpers, `BirinchishopError`, webhook signature verification and `fillTrackingUrl`.

[0.2.0]: https://github.com/Birinchishop/birinchishop-node/releases/tag/v0.2.0
[0.1.0]: https://github.com/Birinchishop/birinchishop-node/releases/tag/v0.1.0
