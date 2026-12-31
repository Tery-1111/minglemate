# IntaSend webhook

The `intasend-webhook` Edge Function lives in this repository. Production
previously ran a deployed-only copy that trusted the request body and
unlocked Section 2 without asking IntaSend whether the invoice was paid.

## What the function does

1. Rejects `POST .../request-stk`. That unauthenticated sandbox initiation
   path is retired. Current M-Pesa charges go through `initiate-payment`.
2. Requires the IntaSend webhook `challenge` to match
   `INTASEND_WEBHOOK_CHALLENGE`. IntaSend does not HMAC-sign webhooks; the
   challenge plus a server-side status lookup are the authenticity checks.
3. Looks the invoice up with `POST /api/v1/payment/status/` using
   `INTASEND_SECRET_KEY`. The webhook body is never treated as proof of
   payment.
4. Unlocks Section 2 only when the looked-up invoice is `COMPLETE`, the
   amount equals `INTASEND_SECTION2_AMOUNT`, and `api_ref` is an existing
   user id.
5. Records `invoice_id` in `intasend_webhook_events` so a replay is a no-op.

## Required secrets

Set these on the production project. Do not commit values.

| Name | Purpose |
| --- | --- |
| `INTASEND_SECRET_KEY` | Server-side IntaSend secret used for status lookup |
| `INTASEND_WEBHOOK_CHALLENGE` | Challenge string configured on the IntaSend webhook |
| `INTASEND_SECTION2_AMOUNT` | Expected invoice amount, for example `100.00` |
| `INTASEND_ENV` | `production` or `sandbox` (sandbox if unset) |
| `SUPABASE_URL` | Provided by the platform |
| `SUPABASE_SERVICE_ROLE_KEY` | Provided by the platform |

`INTASEND_PUBLIC_KEY` is unused by the hardened function.

## Deploy

JWT verification must be off. IntaSend does not send a Supabase JWT.

```bash
supabase functions deploy intasend-webhook --no-verify-jwt
```

Point the IntaSend dashboard webhook at:

`https://mhdjnhiqahsllbczbzpk.supabase.co/functions/v1/intasend-webhook`

and set the same challenge string stored in `INTASEND_WEBHOOK_CHALLENGE`.
