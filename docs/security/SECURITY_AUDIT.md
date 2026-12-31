# MingleMate security audit — 167 controls

**Date:** 2026-12-31  
**Scope:** repository `main` at `eefeebb`, live frontend headers at `https://minglemate.vercel.app`.  
**Out of scope for this pass:** production Supabase dashboard, Auth settings, Edge Function secrets, live `pg_policies` / grants. Those items are **NEEDS VERIFICATION**.  
**Method:** static inspection of `src/`, `supabase/migrations/`, `supabase/sql/production/`, `supabase/functions/`, `vercel.json`, CI, tests, and existing security docs. Live HTTP headers were fetched. Production database and dashboard were not queried.  
**Rule used:** a control is **IMPLEMENTED** only when evidence shows the requirement holds **and** a test or live observation proves it. Code without a proving test is **PARTIAL**.  
**Remediation rule:** smallest change that closes the gap; reuse existing Supabase Auth, RLS, RPCs, Edge Functions, and tables. Existing mechanisms that already suffice are flagged. Fastify is not required to close most of these gaps.

Known product facts used throughout:

- Chat inserts require `is_bot = true` (`supabase/sql/production/20261230120000_production_admin_matches_messages_progress.sql`; `src/pages/Chat.jsx` `TYPED_CHAT_ENABLED = false`).
- Owner rule: no user-authored free text visible to any other user.
- A legacy deployed-only `intasend-webhook` Edge Function is reported to unlock payments without provider verification (being fixed elsewhere). It is absent from this repository.

---

## 1. Counts

| Status | Count |
|---|---:|
| IMPLEMENTED | 2 |
| PARTIAL | 97 |
| MISSING | 44 |
| NOT APPLICABLE | 4 |
| NEEDS VERIFICATION | 20 |
| **Total** | **167** |

IMPLEMENTED: **33** (HTTPS/TLS, live headers), **145** (lockfile + `npm ci` in CI).

---

## 2. Architecture snapshot (what exists today)

| Layer | Reality |
|---|---|
| Frontend | Vite + React 19 SPA on Vercel |
| Auth | Supabase Auth (password, Google, email OTP confirmation, password reset) |
| Data | Postgres 17 via PostgREST + RLS + SECURITY DEFINER RPCs |
| Privileged HTTP | Supabase Edge Functions: `initiate-payment`, `payment-callback`, `match-generator`, `send-notification`, `request-account-deletion`, `health` |
| Fastify | Not present |
| Production schema | Hand-applied files under `supabase/sql/production/`. Staging/chain files under `supabase/migrations/` are not a proof of production state |

Production SQL files that record **APPLIED**: `20261022150000`, `20261022160000`, `20261022170000`, `20261116090000`, `20261115090000`, `20261115120000`, `20261213230000`.  
Files that still say **NOT APPLIED** in their header: `20261022180000`, `20261206120000`, `20261206130000`. Later application is unverified here.  
`20261230120000` and `20261231120000` are in the production folder; live application was not re-checked in this pass.

---

## 3. Full 167-row table

Legend: **I** IMPLEMENTED · **P** PARTIAL · **M** MISSING · **N/A** NOT APPLICABLE · **NV** NEEDS VERIFICATION.

### 3.1 Identity and account security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 1 | Authentication | P | `src/pages/Signup.jsx`, `Login.jsx`, `VerifyCode.jsx`, `AuthGuard.jsx` (`getUser()` + `email_confirmed_at`). `scripts/test-otp-flow.mjs` mocks the client. | Live Auth project settings unverified. Smallest close: confirm dashboard Auth providers and email confirmation; add one hosted smoke test later. |
| 2 | Password security | NV | App never stores passwords. Hashing is Supabase Auth. `supabase/config.toml` is local-only (`minimum_password_length = 6`). | Check production: hash algorithm, min length, leaked-password protection. Raise min length in dashboard if below 8. No app rewrite. |
| 3 | Email verification | P | `AuthGuard.jsx` blocks unconfirmed users. Local `enable_confirmations = true`. | Confirm production “Confirm email” is on. Existing AuthGuard already enforces the app side. |
| 4 | Password reset security | P | `ForgotPassword.jsx` + `ResetPassword.jsx` use `resetPasswordForEmail` / `updateUser`. Recovery session required. | Confirm production reset-token TTL and single-use. Keep Supabase reset; do not build a custom token table. |
| 5 | MFA | M | No MFA UI. Local `auth.mfa.totp.enroll_enabled = false`. | Enable TOTP in dashboard for admin accounts; gate `/admin` and `is_admin()` on `aal2`. No custom MFA. |
| 6 | Brute-force protection | P | Turnstile on login/signup/reset (`Turnstile.jsx`). Local Auth rate limits in `config.toml`. | Confirm production CAPTCHA + Auth rate limits. Existing Supabase controls suffice if enabled. |
| 7 | Account enumeration protection | P | Login/signup/reset/OTP screens show generic errors (`Login.jsx`, `Signup.jsx` `user_already_exists`, `ForgotPassword.jsx`, `VerifyCode.jsx`). | Confirm GoTrue production responses. Client path already exists. |
| 8 | Account takeover protection | M | No new-device / unusual-login detection or user-facing recovery beyond email reset. | Smallest close: enable Auth email notifications for password/email change; document recovery. Skip custom anomaly ML. |
| 9 | Reauthentication | M | No password-change screen. Local `secure_password_change = false`. Account deletion uses current session only. | Enable `secure_password_change` in dashboard; require recent login before deletion if Auth supports it. |
| 10 | Account recovery security | P | Recovery is email-link only (`ResetPassword.jsx`). | Confirm redirect allow-list includes `/reset-password` only. Keep email recovery; add MFA for admins (control 5). |

### 3.2 Authorization and access control

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 11 | RBAC | P | `admin_users` + `is_admin()` / `am_i_admin()` in `20261231120000_production_admin_backend.sql`. No moderator/superadmin roles. | Keep two roles (user, admin) until moderation actions exist. Do not invent a role matrix now. |
| 12 | Permission-based authorization | P | Admin RPCs re-check `is_admin()`. User operations rely on RLS + grants. | Sufficient if live RLS matches production SQL. Verify, do not add a permission service. |
| 13 | Object-level authorization | P | Pairing helpers `users_are_paired` / `is_section2_partner` (`20261115090000`). Matches SELECT participant-only (`20261115120000`). Payment intents revoked from clients (`20261022150000`). | Live `users` / `messages` SELECT policies are not fully recorded in production SQL. Verify with `inspect_state.sql` / `audit_rls.sql`. |
| 14 | Ownership verification | P | Users UPDATE own-row + column grants (H-1 migration + production hotfixes). Matches client UPDATE revoked. Photos storage path = `auth.uid()`. | Confirm production `users` UPDATE grants. Existing grants/triggers are the close. |
| 15 | Message authorization | P | Insert policy requires `sender_id = auth.uid()`, `is_bot = true`, pairing, no block (`20261230120000`). SELECT policy is in the chain (`messages_select_participants`) but not restated in production SQL. | Verify production SELECT policy. Keep bot-only inserts. |
| 16 | Profile access control | P | Contact columns withheld (`20261022160000`). `profiles_public` is `security_invoker` and includes `bio` (`20261022150000`). `MatchDetail.jsx` shows partner `bio`. | Owner free-text rule: stop exposing `bio` / `profile_prompts` to other users (drop from `profiles_public` and partner reads). Keep own-profile edit. |
| 17 | Administrative authorization | P | Admin RPCs check `is_admin()`. `Admin.jsx` uses `getSession()` then `am_i_admin()`. Another agent is changing admin code on other branches. | Confirm production admin SQL applied and membership row exists. Add MFA (control 5). Do not move admin RPCs to Fastify. |
| 18 | Privilege escalation prevention | P | `admin_users` RLS on, no client policies, grants revoked. Users cannot write `status` / `reputation_score` after H-1 + `20261213230000`. | Verify live grants. Existing revoke + trigger is the close. |
| 19 | Deny-by-default | P | Several tables revoke client access (`payment_intents`, `admin_*`). `photos_select_authenticated` uses `true` (`20261231120000_production_parity.sql`). | Verify every exposed table has RLS on. Enable RLS where off; do not add a new API gateway for this. |
| 20 | Administrative action restrictions | P | Campus RPCs exist. Production admin SQL has no suspend/ban/delete-user RPC. `guard_users_client_update` blocks self-unsuspend if already suspended. | Smallest close: one `admin_set_user_status` RPC that checks `is_admin()` and writes `admin_audit_log`. Reuse existing tables. |

### 3.3 Session and token security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 21 | Session management | P | `@supabase/supabase-js` session. `AuthGuard` revalidates with `getUser()`. | Confirm production session settings. Keep Supabase Auth as the only session authority. |
| 22 | Session expiration | NV | Local `jwt_expiry = 3600`. `[auth.sessions]` commented out. | Check production JWT expiry, inactivity timeout, time-box. |
| 23 | Session revocation | P | `signOut()` on logout/reset/delete. No “sign out all devices” UI. | Smallest close: call `signOut({ scope: 'global' })` on password reset (already signs out) and add one Settings action. |
| 24 | Logout invalidation | P | `Home.jsx` / `Settings.jsx` call `signOut()`. | Confirm refresh-token revoke on logout in production Auth. |
| 25 | Device/session management | M | No session list UI. | Optional later: Supabase Auth session list if the plan exposes it. Not a launch blocker if global sign-out exists. |
| 26 | Secure cookies | P | SPA stores session in JS storage (supabase-js default), not HttpOnly cookies. XSS can steal tokens. | Keep bearer-in-JS for the SPA. Tighten CSP (`unsafe-inline`). Do not invent a cookie session layer. |
| 27 | Access-token lifecycle | NV | Local JWT 1 hour. | Check production JWT expiry. Keep ≤ 1 hour. |
| 28 | Refresh-token rotation | NV | Local `enable_refresh_token_rotation = true`. | Check production rotation is on. |
| 29 | Token revocation | P | Logout and user delete revoke sessions in app flows. Access JWTs remain valid until expiry (Supabase behaviour). | Keep short JWT expiry. For admin/payment, Edge Functions already call `auth.getUser()`. |
| 30 | Token reuse detection | NV | Local `refresh_token_reuse_interval = 10`. | Check production reuse detection / rotation. |
| 31 | Token verification | P | Edge Functions use `auth.getUser(token)`. `payment-callback` has `verify_jwt = false` (correct for Daraja). `match-generator` `bearerRole()` decodes JWT payload after gateway verify. | Keep `getUser()`. If Fastify is added later, verify JWKS + iss + aud + exp + alg. Do not add Fastify just for this. |
| 32 | Password-change invalidation | NV | Reset flow signs out after `updateUser`. Other-session revoke on password change is an Auth setting. | Check production “revoke sessions on password change”. |

### 3.4 API and application security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 33 | HTTPS/TLS | I | Live `https://minglemate.vercel.app` returns HTTPS and `strict-transport-security: max-age=63072000; includeSubDomains; preload`. | None for the SPA. Confirm Supabase API is HTTPS-only (default). |
| 34 | Rate limiting | P | `initiate-payment` 5 STK/hour/user. Chain has `messages_rate_limit`; production SQL does not restate it. Auth rate limits are dashboard. | Confirm production Auth limits. Add the existing message-rate trigger to production if absent. No Fastify required. |
| 35 | CORS | P | Edge allow-list for production + localhost. Unknown Origin still receives `ALLOWED_ORIGINS[0]` (browser still blocks mismatch). Live SPA sends `access-control-allow-origin: *` (Vercel static default). | Smallest close: return no ACAO (or 403) when Origin is not allow-listed. SPA `*` is not the data API. |
| 36 | CSRF protection | N/A | Browser calls Supabase with `Authorization` bearer, not cookie session auth. | Remains N/A unless Fastify introduces cookie sessions. If it does, add CSRF then. |
| 37 | XSS protection | P | No `dangerouslySetInnerHTML`. React escapes text. CSP allows `'unsafe-inline'` for scripts/styles. | Keep React escaping. Later: nonce CSP if inline scripts can be removed. Bio display is a privacy issue, not XSS. |
| 38 | SQL injection protection | P | Client uses supabase-js. RPCs use parameters. | Keep parameterized access. Review any future dynamic SQL. |
| 39 | NoSQL injection protection | N/A | No NoSQL store. | None. |
| 40 | Input validation | P | Payment phone/purpose checks; photo client checks; profile length checks. No shared schema layer. | Add missing server checks on existing RPCs/Edge Functions (bio length already `bio_max_300`). Do not add Fastify solely for JSON schema. |
| 41 | Output validation | P | Contact columns revoked; `my_payment_status` omits secrets. `profiles_public` still returns `bio`. | Narrow `profiles_public` columns. Existing views/grants are the tool. |
| 42 | Security headers | P | Live CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy. CSP has `unsafe-inline`. No header test in CI. | Keep current `vercel.json` headers. Optional CI curl check. |
| 43 | Error handling | P | Auth screens use generic errors. `initiate-payment` and `send-notification` 500 bodies can include `error.message`. `PhotoUpload.jsx` shows `uploadError.message`. | Return generic client errors from those three paths. |
| 44 | HTTP method restrictions | P | `request-account-deletion` rejects non-POST. Other functions rely on platform defaults. | Add the same method check to client-facing Edge Functions. |
| 45 | Request-size limits | NV | Platform limits not recorded in repo. | Check Vercel / Supabase Edge body limits. |
| 46 | Pagination limits | P | Admin lists page at 25; chat `.limit(200)`; messages `.limit(100)`. `config.toml` `max_rows = 1000` is local. | Confirm production `max_rows`. Existing limits are enough if live. |
| 47 | SSRF protection | P | Edge fetches go to Daraja, OneSignal, Supabase. Callback URL is env-configured. | Keep allow-listed outbound hosts. Do not add a generic URL fetcher. |
| 48 | WAF | NV | Vercel/Supabase WAF not visible in repo. | Check Vercel firewall / Supabase network settings. |
| 49 | DDoS protection | P | Vercel + Supabase platform absorb baseline traffic. App has payment throttle only. | Rely on platform DDoS. Add Auth CAPTCHA if off. |
| 50 | API version security | M | No versioned public API; PostgREST + function names are unversioned. | Inventory deployed functions; delete unused ones (`intasend-webhook` after replacement). |

### 3.5 File and media security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 51 | Upload authentication | P | Uploads use the user session (`Photos.jsx`, `PhotoUpload.jsx`). Storage insert policy requires authenticated owner folder. | Verify live storage policies. Existing policies suffice if applied. |
| 52 | Upload authorization | P | `user_photos_owner_insert` path folder = `auth.uid()` (`20261108190000`, parity migration). | Verify live. |
| 53 | File-size restrictions | P | Client 5 MB cap. Local storage `file_size_limit = 50MiB`. | Set production bucket limit to 5 MB. Dashboard setting, no new service. |
| 54 | File-type validation | P | Client allows JPEG/PNG/WebP. | Set bucket `allowed_mime_types` to `image/jpeg` (uploads are re-encoded JPEG). |
| 55 | Magic-byte validation | P | Client sniffs magic bytes. Direct Storage API can skip the UI. | Bucket MIME + size is the smallest server close. Optional Edge sniff only if abuse appears. |
| 56 | Filename randomization | P | `Photos.jsx` uses `{uid}/{type}_{timestamp}.jpg`. `PhotoUpload.jsx` uses `{uid}/{slot}.jpg`. | Accept owner-folder names; authorization is the folder, not the filename. |
| 57 | Malware scanning | M | No scanner. | Skip until uploads are non-image or public. Images are re-encoded JPEG. |
| 58 | Image processing security | P | Client `resizeImage` to 1200px JPEG. No server decode. | Keep client resize + bucket limits. |
| 59 | Private storage | P | Production record: `user-photos` private; public read policies dropped (`20261108190000`, `20261230120000`). | Re-confirm bucket is private in dashboard. |
| 60 | Signed URLs | P | `src/lib/photoUrls.js` TTL 3600s. | Acceptable. Shorten TTL later if links leak. |
| 61 | File access authorization | P | `can_view_user_photos` + `user_photos_authorized_read`. Production SQL notes rolled-back tests on 2026-11-13. | Re-verify live; CI does not run storage tests. |
| 62 | File deletion authorization | P | Owner delete policy on own folder. Account deletion cleans storage. | Verify live delete policy. |
| 63 | Metadata protection | P | Uploads re-encoded to JPEG via canvas (`imageResize.js`), which typically drops EXIF. Not proven by a test. | Add one unit test that output has no GPS EXIF. No new pipeline. |
| 64 | Upload abuse protection | M | No per-user upload quota. | Smallest close: Storage policy already limits to two slots if upsert paths stay fixed; add a simple rate limit only if abuse appears. |

### 3.6 User privacy and data protection

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 65 | Data minimization | P | App collects campus profile, photos, questionnaires, contacts. | Keep current fields. Do not add new PII. |
| 66 | Data classification | M | No classification doc in repo before this audit. | Add `DATA_CLASSIFICATION.md` (this PR). No schema change. |
| 67 | Profile privacy | P | No public directory. Discover shows limited cards. Pause exists. No per-field visibility except contact `share_*`. | Hide free text from others (control 16). Keep pause. |
| 68 | Private messaging protection | P | Bot-only inserts; typed chat UI off. Partner can still read `bio`. | Keep bot-only chat. Hide bio/prompts from partners. |
| 69 | Personal information protection | P | Phone/email/socials withheld from direct SELECT; reveal via `get_unlocked_contacts` after paid Connect + consent + no block (`20261108190000`). | Verify live grants. Existing RPC is the close. |
| 70 | Location privacy | P | `residence_type` is coarse. Geolocation permission denied in headers. `profiles_public` includes `residence_type`. | Drop `residence_type` from partner-visible projection if it is not needed on match cards. |
| 71 | Data retention | M | No retention schedule. | Write retention periods in privacy docs; implement deletion jobs later. |
| 72 | Account deletion | P | Two-phase deletion SQL + Edge Function. Tests: `scripts/test-b1-retry.mjs`, account-deletion SQL scripts. `docs/ACCOUNT_DELETION_OUTSTANDING_VERIFICATION.md` still lists backup evidence as open. | Confirm production function + SQL applied. Existing flow is the close. |
| 73 | Data export protection | M | No export feature. | If export is required, add one authenticated RPC that returns only `auth.uid()` rows. |
| 74 | Consent management | P | Signup checkbox is required but not stored. Contact `share_*` flags are stored. | Persist `terms_accepted_at` on `users` via existing signup trigger. |
| 75 | Data access restrictions | P | Admin sensitive reads need a reason and write `admin_audit_log` (`admin_user_detail`). | Confirm production admin SQL applied. |
| 76 | Privacy-preserving notifications | P | `send-notification` requires pairing; caller supplies `message` text (max 500). | Ignore client `message`/`heading`; send a fixed “You have a new match” string. |
| 77 | Privacy-safe analytics | P | PostHog: autocapture off, session recording off. Sentry: `sendDefaultPii: false`, strips cookies/headers. | Keep. Confirm production keys are set only in Vercel env. |

### 3.7 Database and infrastructure security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 78 | Database access control | NV | Direct DB URL is not in the repo. Backup workflow expects a pooler secret. | Check who holds DB passwords and whether network restrictions are on. |
| 79 | Least-privilege database accounts | P | Client uses anon key + user JWT. Edge Functions use service role. | Confirm no service role in Vercel frontend env. |
| 80 | Supabase RLS | P | Many production tables enable RLS in production SQL. Production SQL never records `ALTER TABLE public.users ENABLE ROW LEVEL SECURITY` or `messages`. Chain does. Compatibility audit claims users RLS on — not re-verified here. | Run read-only `audit_rls.sql` on production. Enable RLS + existing policies where off. |
| 81 | RLS policy testing | P | Scripts exist (`verify-rls-closure.mjs`, `test-users-update-hardening.mjs`) but CI skips hosted/local-stack RLS tests. | Run the existing scripts against staging; add them to CI when a stack is available. |
| 82 | Service-role protection | P | `src/` has no service-role string. Edge Functions read `SUPABASE_SERVICE_ROLE_KEY`. | Confirm Vercel env has only `VITE_*` public keys. Add a CI grep of the built bundle. |
| 83 | Database encryption at rest | NV | Supabase platform default; not visible in repo. | Confirm in dashboard / plan docs. |
| 84 | Database encryption in transit | NV | App uses HTTPS to Supabase. Direct DB SSL setting unverified. | Confirm SSL enforcement. |
| 85 | Network segmentation | NV | `config.toml` network restrictions are local defaults (allow all). | Check production DB network restrictions. |
| 86 | Firewall rules | NV | Same as 85. | Same check. |
| 87 | Administrative interface protection | P | `/admin` is an SPA route gated by `am_i_admin()`. Supabase Studio is dashboard-auth. | MFA for admin (control 5). Do not expose Studio. |
| 88 | Environment separation | P | Docs name production `mhdjnhiqahsllbczbzpk` and staging `ifiewinipbxxfvzpzezd`. Historical CLI link pointed at staging. | Confirm Vercel production env points at production Supabase. |
| 89 | Infrastructure patching | P | Dependabot PR #17 merged. CI uses Node 22. No patch policy. | Keep Dependabot; pin Node 24 if that is the owner target. |

### 3.8 Secrets and cryptographic security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 90 | Secrets management | P | `.gitignore` ignores `.env*`. Edge secrets live in Supabase. | Confirm production secrets list (names only). |
| 91 | API-key protection | P | Frontend uses `VITE_SUPABASE_ANON_KEY`. OneSignal app id is public in `index.html` (expected). | Confirm no secret `VITE_` vars. |
| 92 | Secret rotation | M | `SECURITY-REPORT.md` records burned history secrets; rotation unverified. | Rotate anon key / any still-valid historical secrets. |
| 93 | Encryption-key management | NV | JWT signing keys are Supabase-managed. | Confirm dashboard key access is owner-only. |
| 94 | Encryption-key rotation | M | No documented rotation. | Document Supabase JWT key rotation steps. |
| 95 | Sensitive-data encryption | M | Contacts stored as ordinary columns. | RLS + column grants are the current control. Application-level encryption is not the smallest close. |
| 96 | Password hashing | P | Delegated to Supabase Auth. | Same dashboard check as control 2. |
| 97 | Secure random generation | P | `initiate-payment` uses `crypto.randomUUID()` for `callback_key`. | Keep. |
| 98 | Secret leakage prevention | P | `.env` ignored now. Commit `4d783d8` added `.env` historically. No secret scan in CI. | Add GitHub secret scanning / gitleaks in CI. Do not rewrite history unless a live secret is still valid. |

### 3.9 Platform-specific business security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 99 | Subscription security | N/A | No subscription product. Connect / Force Connect are one-shot purchases. | None. |
| 100 | Payment verification | P | `payment-callback` checks per-intent `ck`, amount, receipt; WP2 tests in `scripts/test-wp2-payment-callback.mjs`. Legacy `intasend-webhook` is deployed-only and reported unsafe. WP2 production SQL headers still say NOT APPLIED. | Finish the IntaSend fix already in flight. Confirm WP2 SQL applied. Keep verification in the existing Edge Function. |
| 101 | Payment callback security | P | Daraja callback authenticated by intent ticket. `verify_jwt = false` is required. IntaSend path unverified in repo. | Same as 100. |
| 102 | Transaction integrity | P | Unique `mpesa_transaction_id`; consume is conditional UPDATE; unlock RPCs re-read effect. | Confirm production unique constraints. |
| 103 | Idempotency | P | Receipt unique + processed callback cache written last. Tests cover repeats. | Keep. |
| 104 | Stage-purchase authorization | P | Unlock only after succeeded intent via `complete_connect_unlock` / `complete_force_connect`. Section 2 purchase refused. | Confirm live RPCs. React is not the authority (`Payment.jsx` uses `my_payment_status`). |
| 105 | Pair-bound purchase protection | P | Connect requires `users_are_paired`. Force Connect refuses existing match. | Keep. |
| 106 | Coin-system protection | N/A | No coin balance UI. Legacy `token_purchases` is historical. | Keep client grants revoked (`verify-rls-closure.mjs` intent). |
| 107 | Gift transaction protection | P | `gift_transactions` appears in deletion SQL; no client gift flow found. | Confirm table RLS/grants on production. No new gift feature. |
| 108 | Business-rule enforcement | P | Prices are server constants in `initiate-payment`. | Keep. Confirm deployed function matches repo. |
| 109 | Admin transaction auditing | P | `admin_overview` lists intents. Manual release path in `docs/MANUAL-PAYMENT-RECONCILIATION.md`. | Confirm WP2 review queue exists live. |
| 110 | Fraud detection | M | No velocity/fraud rules beyond STK throttle and unresolved-purchase lock. | Keep the existing purchase lock. Add alerts on `refund_review_required` later. |

### 3.10 Social safety and abuse prevention

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 111 | User blocking | P | `user_blocks` RLS; message insert and `get_unlocked_contacts` honour blocks. | Verify live. Existing tables suffice. |
| 112 | User reporting | P | `reports_insert_after_contact`; Chat report prompt writes `reason`. | Keep. Report text is admin-only. |
| 113 | Moderation controls | P | Admin can list reports. No suspend/hide action in production admin SQL. | Add one admin status RPC (control 20). |
| 114 | Spam prevention | P | Typed chat off; bot-only inserts. Payment throttle exists. | Keep bot-only. Confirm message rate trigger on production. |
| 115 | Harassment prevention | P | Block + report exist. No pattern detection. | Existing block/report is enough for now. |
| 116 | Fake-account detection | P | Email confirmation + Turnstile. Campus is client-set `campus_id` after domain lookup (`ProfileSetup.jsx`). | Derive `campus_id` in `handle_new_user` / a trigger from the verified auth email; revoke client UPDATE of `campus_id`. |
| 117 | Account suspension | P | Client cannot clear suspension (`20261213230000`). No admin UI/RPC to suspend. Discover suspension filter lives in the H-1 migration; production application unverified. | Same admin status RPC as control 20. Confirm `discover_candidates` excludes suspended users. |
| 118 | Ban evasion controls | M | No device/email reuse detection. | Defer. Email confirmation is the current control. |
| 119 | Moderator permissions | M | Only `admin_users`. | Defer until a second operator exists. |
| 120 | Moderation audit trail | P | Sensitive admin views audited. Report listing is not an action log. | Write `admin_audit_log` from the new status RPC. |

### 3.11 Logging, monitoring and audit trails

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 121 | Structured logging | M | Edge Functions use `console.error`. | Add JSON `console.log` fields on existing functions. No new log stack required. |
| 122 | Authentication logging | NV | Supabase Auth logs exist on the platform. | Confirm log access and retention in dashboard. |
| 123 | Authorization logging | M | RLS denials are not application-logged. | Rely on Supabase API logs; no custom deny logger yet. |
| 124 | Admin audit trails | P | `admin_audit_log` for sensitive detail reads. | Confirm table exists live. |
| 125 | Account-change auditing | M | No app audit of password/email/MFA changes. | Enable Auth notification emails; dashboard logs. |
| 126 | Session monitoring | M | None in app. | Defer. |
| 127 | Payment auditing | P | Intent bookkeeping columns, receipts, review flags. | Confirm WP2 columns live. |
| 128 | Upload monitoring | M | Rejected uploads are client-only. | Optional Storage logs in dashboard. |
| 129 | Rate-limit monitoring | M | 429s are not aggregated. | Defer. |
| 130 | Security alerts | M | `system_alerts` on report volume. No paging. | Point existing `system_alerts` at an owner email/webhook if `pg_net` is already enabled. |
| 131 | Log protection | NV | Log access is dashboard/Vercel. | Confirm only owners can read logs. |
| 132 | Sensitive-data redaction | P | Sentry strips PII. Payment code logs intent ids, not secrets. | Keep. Avoid logging tokens/phones. |
| 133 | Request correlation | M | No request IDs. | Add `x-request-id` only if Fastify is introduced. |
| 134 | Log retention | NV | Platform retention unknown. | Check Supabase/Vercel retention. |

### 3.12 Backup and disaster recovery

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 135 | Automated backups | P | `.github/workflows/weekly-db-backup.yml` is manual-only and documented disabled. Supabase plan backups unverified. `docs/BACKUP_PREFLIGHT_REPORT.md` verdict NOT READY (2026-10-21). | Enable Supabase scheduled backups if the plan includes them. That is smaller than operating GitHub dump artifacts. |
| 136 | Backup encryption | NV | Depends on Supabase / artifact storage. | Confirm. |
| 137 | Backup access control | NV | Same. | Confirm. |
| 138 | Backup isolation | M | No isolated copy documented. | Use provider backups in a separate project/account. |
| 139 | Backup retention | M | Workflow artifact retention 7 days if enabled. | Set provider retention. |
| 140 | Restore testing | M | No restore test recorded. | One documented restore to staging. |
| 141 | Recovery procedures | P | Matching rollback docs exist. Backup preflight lists gaps. | Write one restore runbook. |
| 142 | Recovery objectives | M | No RPO/RTO. | Owner decision: write two numbers. |
| 143 | Backup monitoring | M | No failed-backup alert. | Use provider backup alerts if available. |

### 3.13 Development and supply-chain security

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 144 | Dependency scanning | P | Dependabot PR merged. CI does not run `npm audit`. | Add `npm audit --omit=dev` or keep Dependabot alerts on. |
| 145 | Lockfile integrity | I | `package-lock.json` committed. CI runs `npm ci`. | None. |
| 146 | Automated dependency updates | P | Historical Dependabot PRs. No `dependabot.yml` in the tree now. | Re-add a minimal Dependabot config. |
| 147 | Secret scanning | M | No CI secret scan. | Enable GitHub secret scanning. |
| 148 | SAST | M | ESLint only. | Optional later. |
| 149 | DAST | M | None. | Optional later. |
| 150 | API security testing | P | WP2 payment tests run in CI. | Keep. Add IntaSend negative test when that function lands in repo. |
| 151 | Authorization testing | P | Users-update tests run in CI. RLS closure script is excluded from CI. | Run existing RLS scripts on staging; no new framework. |
| 152 | Fuzz testing | M | None. | Defer. |
| 153 | Code review | P | Changes land via PRs. Required reviews unverified. | Require one review on `main` if not already. |
| 154 | CI/CD security | P | CI `permissions: contents: read`. Vercel deploy path unverified here. | Confirm production deploys only from `main`. |
| 155 | Build integrity | NV | Who can deploy Vercel/Supabase is not in repo. | Check org membership and branch protection. |
| 156 | Security patch management | M | No written SLA. | One-line policy: critical patches within a set window. |
| 157 | Penetration testing | P | `SECURITY-REPORT.md` (2026-09-18) is partly stale (`docs/docs-reconciliation-2026-10-14.md`). | Re-test after Critical/High closes. |

### 3.14 Incident response

| No. | Control | Status | Evidence | Gap / smallest close |
|---:|---|---|---|---|
| 158 | Incident response plan | M | No IR doc. | Add `INCIDENT_RESPONSE.md` (this PR, short). |
| 159 | Credential compromise procedure | M | Rotation mentioned in old checklist only. | Same IR doc: rotate keys, revoke sessions. |
| 160 | Account takeover procedure | M | None. | Same IR doc. |
| 161 | Data breach procedure | M | None. | Same IR doc. |
| 162 | Database compromise procedure | M | None. | Same IR doc. |
| 163 | DDoS response procedure | M | None. | Same IR doc: Vercel/Supabase status + pause signups. |
| 164 | Vulnerability response procedure | M | None. | Same IR doc. |
| 165 | Recovery procedure | M | Matching rollback only. | Point IR doc at backup restore. |
| 166 | Incident evidence preservation | M | None. | Same IR doc: export logs before rotation. |
| 167 | Post-incident review | M | None. | Same IR doc. |

---

## 4. NEEDS VERIFICATION — exact checks

Do these read-only. Do not paste secret values into tickets.

### 4.1 Supabase Auth (dashboard → Authentication)

1. Confirm email enabled.  
2. Minimum password length and leaked-password protection (HaveIBeenPwned).  
3. CAPTCHA / Turnstile **enforced** (not only rendered in the UI).  
4. Rate limits: sign-in, OTP, password reset, token refresh.  
5. JWT expiry, refresh rotation, reuse interval.  
6. Session inactivity timeout and time-box.  
7. Secure password change / reauthentication.  
8. MFA/TOTP available and whether any admin has enrolled.  
9. Redirect allow-list: `https://minglemate.vercel.app/**` and `/reset-password` only.  
10. Site URL is production, not localhost.  
11. Password-change session revocation.

### 4.2 Database / RLS (SQL editor, read-only)

Run `supabase/sql/audit_rls.sql` and `supabase/sql/inspect_state.sql`. Record:

- `relrowsecurity` for `users`, `messages`, `matches`, `photos`, `campuses`, `notifications`, `reports`, `token_purchases`, `gift_transactions`, `payments`.  
- Policies on `users` SELECT/UPDATE and `messages` SELECT.  
- Column grants: `phone`, `email`, `bio`, `campus_id` UPDATE.  
- `get_match_contact` absent or revoked.  
- `my_payment_status` present or absent.  
- Whether `20261206120000`, `20261206130000`, `20261230120000`, `20261231120000` effects are live.

### 4.3 Storage

- `user-photos` public flag, file size limit, allowed MIME types.  
- Policies: authorized read, owner insert/update/delete.

### 4.4 Edge Functions and secrets (names only)

- Deployed functions list, including whether `intasend-webhook` is still ACTIVE.  
- `verify_jwt` flags.  
- Secret **names**: `MPESA_*`, `INTASEND_*`, `ONESIGNAL_*`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_FUNCTION_URL`.  
- Confirm `MPESA_CALLBACK_URL` points at `payment-callback`.

### 4.5 Platform

- Supabase plan backups, PITR, retention, restore test date.  
- DB SSL and network restrictions.  
- Log retention and who can read logs.  
- Vercel env: only public `VITE_*` keys.  
- Vercel firewall / deployment protection.  
- GitHub branch protection and who can deploy.

### 4.6 Frontend live

- Confirm production bundle contains no service-role key (already absent from `src/`).  
- Confirm Turnstile site key is set so the widget actually renders.

---

## 5. Prioritized backlog (smallest change)

Existing mechanisms that already suffice are marked **KEEP**.

### Critical

| ID | Gap | Smallest close | Fastify? |
|---|---|---|---|
| C1 | Legacy `intasend-webhook` can unlock without provider verification | Disable or replace that one function with the same ticket/amount checks `payment-callback` already uses. Work is already in flight elsewhere. | No. Keep Edge Functions. |
| C2 | Production RLS on `users` / `messages` not proven in this pass | Read-only catalog check; if RLS is off, enable it and apply the policies already written. | No. |
| C3 | User-authored `bio` / `profile_prompts` visible to matched users | Remove those columns from `profiles_public` and partner UI reads. | No. |
| C4 | WP2 payment reliability / `my_payment_status` may be unapplied | Apply the existing production SQL if the catalog check shows it missing. | No. |
| C5 | Admin accounts have no MFA | Enable Supabase TOTP; require `aal2` in `is_admin()`. | No. |

### High

| ID | Gap | Smallest close | Fastify? |
|---|---|---|---|
| H1 | Client can set `campus_id` | Trigger from verified auth email domain; revoke client UPDATE of `campus_id`. | No. |
| H2 | Photo limits are client-only | Set bucket 5 MB + `image/jpeg`. | No. |
| H3 | No admin suspend path | One `is_admin()` RPC + audit row. | No. |
| H4 | Production Auth hardening unknown | Dashboard checks in §4.1. | No. |
| H5 | Backups not proven | Turn on provider backups; one restore test. | No. |
| H6 | Historical secrets / no secret scan | Rotate if still valid; enable GitHub secret scanning. | No. |
| H7 | `send-notification` trusts caller message text | Fixed notification copy. | No. |
| H8 | Service-role absence in the built bundle untested | CI grep of `dist/`. | No. |

### Medium

| ID | Gap | Smallest close |
|---|---|---|
| M1 | CORS fallback origin | Reject unknown Origin. |
| M2 | Edge 500 / upload errors leak internals | Generic messages. |
| M3 | Terms acceptance not stored | Column + signup trigger. |
| M4 | Message rate trigger may be absent on production | Apply existing chain trigger if missing. |
| M5 | RLS scripts not in CI | Run on staging; add when stack exists. |
| M6 | CSP `unsafe-inline` | Leave until inline scripts can go; not a rewrite. |
| M7 | `residence_type` on public projection | Drop from `profiles_public` if unused on cards. |
| M8 | No IR / retention docs | Docs only. |

### Low

| ID | Gap | Smallest close |
|---|---|---|
| L1 | No session list UI | Global sign-out in Settings. |
| L2 | Unused deployed functions | Delete after inventory. |
| L3 | Dependabot config missing | Re-add yaml. |
| L4 | EXIF strip untested | One unit test. |
| L5 | SAST/DAST/fuzz/pentest | After Critical/High. |

**KEEP (already sufficient if live state matches repo):** HTTPS/HSTS, lockfile CI, bot-only chat inserts, contact column revokes, `get_unlocked_contacts` consent+block checks, payment server prices, payment intent client revoke, photo signed URLs, account deletion function shape, admin RPC `is_admin()` checks, React output escaping, PostHog/Sentry privacy defaults.

---

## 6. Acceptance-criteria mapping

| Requirement | Implementation evidence | Test evidence |
|---|---|---|
| Authentication | Supabase Auth + AuthGuard | Mock OTP tests only. Live unauthorized rejection **NV**. |
| Authorization | RLS + RPCs | Users-update tests in CI. Cross-user matrix **not** in CI. |
| RLS | Production SQL + chain | `verify-rls-closure.mjs` exists, not in CI. Live catalog **NV**. |
| Messaging privacy | Bot-only insert policy | No CI test of `is_bot = true`. |
| File security | Client checks + storage policies | Production SQL notes rolled-back photo tests (2026-11-13). Not in CI. |
| Payment security | `payment-callback` ticket + amount | `test:wp2-payments` in CI. IntaSend **not** in repo. |
| Rate limiting | Payment 5/hour | No 429 integration test in CI. |
| Secrets | `.gitignore`, no service role in `src/` | No bundle scan. |
| Session security | Supabase session + signOut | Dashboard **NV**. |
| Audit trails | `admin_audit_log` | No automated test. |
| Backup security | Workflow disabled | Restore **not** tested. |
| Incident response | Missing | No exercise. |

---

## 7. What this audit did not do

- No production SQL, dashboard, or secret reads.  
- No application code changes.  
- Admin panel work on other branches was not reviewed beyond `main`.  
- `SECURITY-REPORT.md`, `GATES.md`, and `ADMIN-PANEL-REMEDIATION.md` were treated as historical; current code and production SQL were preferred when they disagreed.
