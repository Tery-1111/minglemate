# API security

Live SPA headers (2026-12-31): HTTPS, HSTS, enforced CSP, `X-Frame-Options: DENY`, `nosniff`. CSP still allows `'unsafe-inline'`.

Client-facing Edge Functions allow-list production and localhost origins. Unknown Origin currently falls back to the first allowed origin; browsers still enforce the mismatch.

There is no Fastify API. PostgREST is the main data API and is protected by RLS and grants.

Smallest closes: reject unknown CORS origins; generic 500 bodies; confirm Auth rate limits. See the audit.
