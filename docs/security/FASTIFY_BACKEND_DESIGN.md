# Fastify backend design (document only)

**Date:** 2026-12-31  
**Status:** proposal. No Fastify code is added by this document.  
**Constraint:** minimum changes, maximum efficiency. Move behind Fastify only what genuinely needs a server. RLS-protected reads and writes stay on Supabase. Do not rewrite working Edge Functions just to have a Node process.

The live app is Vite + React + Supabase (Auth, Postgres 17, RLS, Edge Functions) on Vercel. There is no Fastify server today. The owner checklist assumed Node 24 + Fastify 5; that is a future option, not the current runtime.

---

## 1. Decision in one paragraph

Keep **Supabase Auth** as the only identity authority. Keep **RLS + RPCs** as the authority for user-owned rows. Keep **existing Edge Functions** for payment initiation, Daraja callbacks, matching, notifications, and account deletion until a specific control cannot be closed there. Introduce Fastify only if the owner still wants a Node API after the Critical/High backlog in `SECURITY_AUDIT.md` is closed with dashboard settings, SQL, and small Edge Function edits. If Fastify is introduced, host it first as Vercel serverless functions under `/api` in this same project, verify Supabase JWTs properly, and hold the service-role key only on the server.

---

## 2. What stays on RLS (no Fastify)

These paths are already the right shape: the browser uses the anon key + user JWT, and Postgres decides.

| Operation | Why RLS / RPC is enough |
|---|---|
| Own profile read/update | Column grants + own-row policy + `guard_users_client_update` |
| Section 1 / Section 2 answers | Own-row / partner policies |
| Discover / matches / match history | RPCs and participant policies |
| Bot-only message insert and participant read | `messages_insert_own_sender` (`is_bot = true`) + SELECT policy |
| Blocks, reports insert | Own-row policies |
| Contact reveal | `get_unlocked_contacts` (paid + consent + pair + no block) |
| Buyer payment status | `my_payment_status` (when applied) |
| Photo display | Private bucket + `can_view_user_photos` + signed URLs |
| Admin reads/writes already in SQL | `is_admin()` RPCs |

Do not proxy these through Fastify. A proxy would add latency and a second authorization implementation without closing a named gap.

---

## 3. What already has a server (keep Edge Functions)

| Operation | Current server | Why it already needs a server | Fastify move? |
|---|---|---|---|
| Start M-Pesa STK | `initiate-payment` | Price, pairing, rate limit, service role, Daraja secrets | **No**, unless Edge limits block a proven requirement |
| Daraja callback | `payment-callback` | Provider callback, ticket, amount, unlock RPCs | **No** |
| Weekly matching | `match-generator` | Service role + admin/service gate | **No** |
| Push | `send-notification` | OneSignal secret + pairing | **No** — fix message body in place |
| Account deletion | `request-account-deletion` | Auth admin delete + storage cleanup | **No** |
| Legacy IntaSend webhook | deployed-only `intasend-webhook` | Must verify the provider | **No** — fix or disable the existing function |

Rewriting these in Fastify is a refactor, not a control close.

---

## 4. What would genuinely need Fastify (only if Edge/SQL cannot close it)

Move an operation behind Fastify only when **all** of these are true:

1. A named control is still open after the smallest Supabase change.  
2. The browser must not hold the secret or make the trust decision.  
3. An existing Edge Function is the wrong tool (Node library, longer CPU, shared rate-limit store, or Vercel `/api` same-origin need).

| Candidate | Why a server is required | Prefer first | Fastify only if |
|---|---|---|---|
| Payment provider callbacks | Provider secrets and unlock authority | Existing `payment-callback` | Edge Function cannot be deployed or verified |
| IntaSend verification | Same | Fix/disable `intasend-webhook` | Same |
| Admin MFA step-up | Privileged session assurance | Supabase MFA + `aal2` in `is_admin()` | A custom step-up UI cannot use Auth MFA |
| Upload magic-byte recheck | Client sniff is skippable | Bucket MIME/size limits | Abuse continues after bucket limits |
| Cross-instance rate limit | Serverless memory is not shared | Auth limits + existing payment counter table | A new public unauthenticated endpoint appears |
| Audit log shipping | Tamper-resistant trail | `admin_audit_log` + Supabase logs | Owner requires a separate log sink |

Default recommendation: **do not stand up Fastify to close the current Critical/High list.**

---

## 5. If the owner still wants Fastify

### 5.1 Auth

- Supabase Auth remains authoritative. Fastify never issues its own login JWTs.  
- Accept `Authorization: Bearer <supabase access token>`.  
- Verify: JWKS signature, `alg` allow-list (no `none`), `iss` = `https://<project>.supabase.co/auth/v1`, `aud` = `authenticated`, `exp`/`nbf`, `role`.  
- Then call `auth.getUser(token)` for sensitive routes so a deleted/banned user fails even if the JWT has not expired.  
- Authorize with `auth.uid()` from the verified token. Ignore body user ids.  
- Admin routes also require `is_admin()` **and** `aal2` once MFA is on.

### 5.2 Hosting

**Default:** Vercel serverless functions in this repo under `/api`, same origin as the SPA.

| Option | Pros | Cons |
|---|---|---|
| Vercel `/api` (default) | Same deploy, same origin, no new host | Cold starts; in-memory rate limits do not work;  duration limits |
| Keep Supabase Edge Functions | Already deployed; secrets already there | Deno, not Fastify |
| Separate Node host (Fly/Render/Railway) | Long-lived process, shared memory, cron | New deploy, CORS, secrets, monitoring |
| Fastify on Vercel + keep Edge payments | SPA talks to `/api` for new routes only | Two server styles |

Same-origin `/api` reduces CORS. Payment callbacks from Safaricom/IntaSend should keep hitting the existing public function URL unless those providers are re-pointed in a planned cutover.

### 5.3 Service-role key

- Store `SUPABASE_SERVICE_ROLE_KEY` only in Vercel server env / Supabase Edge secrets.  
- Never `VITE_*`.  
- Prefer the **user JWT + RLS** for user operations. Use service role only for provider callbacks, deletion cleanup, and matching.  
- CI must fail if the built frontend bundle contains the service-role string.

### 5.4 CORS, CSRF, rate limit, validation, logs, errors

- CORS: allow only `https://minglemate.vercel.app` (and explicit preview origins). Reject unknown Origin.  
- CSRF: not needed while the SPA uses bearer tokens. If `/api` ever sets cookie sessions, add CSRF then.  
- Rate limit: use a shared store (Postgres table already used for payment intents, or Upstash). Do not use process memory on Vercel.  
- Validation: JSON schema on every Fastify route (`schema` + `attachValidation`).  
- Logs: JSON lines with request id, route, user id, status. Never log tokens, passwords, callback keys, or message bodies.  
- Errors: generic client body; details only in server logs.

### 5.5 Suggested `/api` surface (minimal)

Only if Fastify is approved:

- `GET /api/health` — no secrets.  
- `POST /api/admin/*` — only if an admin action cannot be an RPC.  
- Do **not** add `/api/messages`, `/api/profiles`, or `/api/photos` CRUD.

---

## 6. Phased plan that does not break the live app

### Phase 0 — Verify and close with existing tools (no Fastify)

1. Run the NEEDS VERIFICATION list in `SECURITY_AUDIT.md`.  
2. Disable or fix `intasend-webhook`.  
3. Enable Auth CAPTCHA, leaked-password protection, MFA for admins.  
4. Confirm RLS on `users` and `messages`; hide `bio` / `profile_prompts` from others.  
5. Apply any missing production SQL already written (WP2, admin backend, bot-only chat).  
6. Set storage bucket limits.  
7. Turn on provider backups.

Live app stays on current Edge Functions and RLS.

### Phase 1 — Owner decision on Fastify

Proceed only if the owner still wants a Node API after Phase 0. Record: hosting, whether payments stay on Edge, and who holds the service-role key.

### Phase 2 — Skeleton only (if approved)

- Add Fastify under `/api` with JWT verification, CORS, schema validation, generic errors.  
- One health route. No traffic move.  
- SPA unchanged.

### Phase 3 — Optional new routes

- Add a Fastify route only for a control Phase 0 could not close.  
- Feature-flag the SPA call. Keep the old path until the new one is proven.

### Phase 4 — Do not migrate working Edge Functions

Leave `initiate-payment`, `payment-callback`, `match-generator`, `send-notification`, and `request-account-deletion` in place unless a measured limit forces a move. If a move happens, run both URLs until provider dashboards are updated, then retire the old URL.

---

## 7. Open owner decisions

1. Is Fastify still required after Phase 0, or was it assumed because the checklist named Fastify?  
2. Hosting: Vercel `/api` vs a separate Node host.  
3. Keep payment callbacks on Edge Functions (recommended) or re-point providers later.  
4. Admin MFA: TOTP required for every admin before `/admin` works.  
5. Bio / prompts: hide from other users (matches the free-text rule) or change the rule.  
6. Backup: rely on Supabase plan backups vs the disabled GitHub dump workflow.  
7. RPO / RTO numbers.  
8. Whether preview deployments may call production Supabase.

---

## 8. Non-goals

- Replacing Supabase Auth.  
- Replacing RLS with Fastify authorization.  
- Rewriting payment Edge Functions for style.  
- Introducing cookie sessions.  
- A second admin UI backend while admin RPCs already exist.
