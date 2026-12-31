# Cookie session design

Design only. No code in this document is to be implemented from it without a separate approval.

Today the browser holds the Supabase session in `localStorage` through `@supabase/supabase-js`. A script that runs on the page can read that session. The goal of control 26 is to keep the session in a cookie the page script cannot read.

## Option A: Vercel serverless with `@supabase/ssr`

Add a small set of Vercel functions that exchange the login result for `HttpOnly`, `Secure`, `SameSite=Lax` cookies, and that refresh the session on the server. The React app would call those functions instead of talking to Supabase Auth directly for sign-in, sign-out, and refresh. Data requests could stay on the current Supabase client if the access token is attached by the server, or they could move behind the same functions.

Effort: moderate. It touches login, signup, Google sign-in, password reset, logout, and the auth guard. The static Vercel project would gain serverless functions, which the current site does not have.

Risks:

- A missing cookie flag or a cookie set on the wrong domain would break login on preview deployments.
- Google sign-in and the password-reset link both return to the site with tokens in the URL. Those callbacks must set the cookie and then remove the tokens from the address bar.
- `SameSite=Lax` is enough for normal navigation. A cross-site POST login would need a CSRF check.
- The current CORS and Turnstile flows assume the browser calls Supabase directly. Those calls would need the new cookie path.

## Option B: the on-hold Fastify backend

Move auth and data access behind the Fastify service already designed and then put on hold. The browser would hold only a Fastify session cookie. Fastify would hold the Supabase session.

Effort: large. It is a new service, a new deploy, and a rewrite of the current direct Supabase calls. It also waits on the decision that put Fastify on hold.

Risks:

- A second production service adds an outage point the current static site does not have.
- Session storage, cookie rotation, and logout must be correct before any page can sign in.
- The existing Edge Functions and RLS rules would have to keep working for any call that still goes straight to Supabase.

## Recommendation

Use option A if cookie sessions are approved. The site is already on Vercel, the change can stay inside this repository, and it does not restart the Fastify project. Keep option B on hold unless a later decision restarts that backend for reasons beyond cookies.

Do not start either option until the owner approves the cookie flags, the preview-domain behaviour, and the Google sign-in callback.
