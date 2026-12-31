# Session and token security

The SPA uses supabase-js sessions (JS storage, bearer tokens). `AuthGuard` revalidates with `getUser()`. Logout calls `signOut()`.

Local `config.toml` sets JWT expiry 3600s and refresh rotation on. Production values are NEEDS VERIFICATION.

Edge Functions that act for a user call `auth.getUser(token)`. `payment-callback` correctly disables gateway JWT verify because Daraja is not a Supabase user.

Do not introduce a second JWT issuer. If Fastify is added later, it must verify Supabase JWTs (JWKS, iss, aud, exp, alg).
