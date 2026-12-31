# Secrets management

Frontend may hold only public values: Supabase URL, anon/publishable key, Turnstile site key, PostHog key, Sentry DSN, OneSignal app id.

Service role, M-Pesa, IntaSend, and OneSignal REST keys belong in Supabase Edge secrets or a future Fastify server env. Never `VITE_*`.

`.env` is gitignored. Commit `4d783d8` historically added `.env`. Rotate any secret that may still be valid. Enable GitHub secret scanning.

This audit did not read live secret values.
