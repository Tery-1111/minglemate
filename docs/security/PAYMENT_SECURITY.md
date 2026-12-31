# Payment security

Current products: Force Connect and Connect tiers. Section 2 purchase is refused. Prices are server constants in `initiate-payment`.

`payment-callback` requires the per-intent `ck` ticket, matching amount, and a usable receipt, then applies existing unlock RPCs. WP2 tests run in CI.

`Payment.jsx` reads `my_payment_status`; React does not grant entitlements.

Legacy deployed-only `intasend-webhook` is reported to unlock without provider verification. Fix or disable that function. Do not move M-Pesa to Fastify while the Edge Function already verifies callbacks.

WP2 production SQL files still say NOT APPLIED in their headers; confirm live.
