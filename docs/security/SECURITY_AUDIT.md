# MingleMate security audit — 167 controls (re-score)

**Date:** 2026-12-31  
**Code baseline:** `origin/main` at `e8e444f`, plus open PR branches #56, #57, and #58.  
**Production rule:** this re-score does not query the production database or dashboard. Live production state for admin phases is taken from the owner instruction and `docs/security/RULE_CHANGE_LOG.md` on main. SQL file headers that still say `STATUS: NOT APPLIED` are noted, but the owner stated PRs #46, #49, #47, and #51–#54 are merged and applied.  
**Scoring rule:** IMPLEMENTED still requires evidence and a test or live observation. A merged control with a CI test can be PARTIAL when a dashboard or production check remains.

## Live-state map

| State | What it means here |
|---|---|
| LIVE | On `main` and applied to production: PRs #46, #49, #47, #51, #52, #53, #54 |
| MERGED NOT LIVE | PR #55 is on `main`. Its production SQL failed. Hotfix PR #58 is open and not treated as live |
| OPEN NOT LIVE | PR #56 (H1, H2, M4, H7) and PR #57 (M1–M3, M5, L1–L4) |
| OWNER ACTION PENDING | TOTP enable and admin enrolment; Turnstile site key and CAPTCHA; leaked-password protection; backups confirmation; GitHub branch protection and secret scanning; burned anon-key rotation; IntaSend secrets |

## Counts — live today

| Status | Count |
|---|---:|
| IMPLEMENTED | 2 |
| PARTIAL | 110 |
| MISSING | 30 |
| NOT APPLICABLE | 4 |
| NEEDS VERIFICATION | 21 |
| **Total** | **167** |

## Counts — after open PRs #56, #57, #58 and the listed owner actions

| Status | Count |
|---|---:|
| IMPLEMENTED | 2 |
| PARTIAL | 120 |
| MISSING | 25 |
| NOT APPLICABLE | 4 |
| NEEDS VERIFICATION | 16 |
| **Total** | **167** |

The projected column does not mark a control IMPLEMENTED just because a PR or dashboard click is planned. Remaining tests, residual gaps, and unverified production checks keep most closed items at PARTIAL.

## Priority key

- **DO NOW:** payment, admin takeover, photo/profile exposure, or recovery risk even with a handful of users.
- **BEFORE GROWTH/LAUNCH:** real gap, acceptable for a tiny private user set if DO NOW items are closed.
- **SKIP FOR NOW:** low value until more users, abuse, or a public launch.

## Full 167-row table

Status is **live today**. Closer is the PR or owner action that changes it. Projected status is in the last column.

| No. | Control | Status | Closer | Priority | Why this priority | Projected | Evidence |
|---:|---|---|---|---|---|---|---|
| 1 | Authentication | PARTIAL | Owner: confirm Auth email confirmation and providers | BEFORE GROWTH/LAUNCH | Login works; live Auth settings are not visible in code. | PARTIAL | src/pages/Login.jsx, Signup.jsx, AuthGuard.jsx; scripts/test-otp-flow.mjs |
| 2 | Password security | NEEDS VERIFICATION | Owner: leaked-password protection and password policy | DO NOW | Hashing is Supabase; leaked-password protection is still an owner dashboard action. | PARTIAL | No app password store. Dashboard setting not in repo. |
| 3 | Email verification | PARTIAL | Owner: confirm Confirm email is on | BEFORE GROWTH/LAUNCH | AuthGuard blocks unconfirmed users; production Auth flag is unverified. | PARTIAL | src/components/AuthGuard.jsx |
| 4 | Password reset security | PARTIAL | Owner: confirm reset TTL and redirect allow-list | BEFORE GROWTH/LAUNCH | Reset uses Supabase email links; token lifetime is a dashboard setting. | PARTIAL | src/pages/ForgotPassword.jsx, ResetPassword.jsx |
| 5 | MFA | PARTIAL | Owner: enable TOTP and enrol the admin | DO NOW | Phase 1 requires aal2 for admin RPCs and the UI can enrol, but TOTP enablement and enrolment are still owner actions. | PARTIAL | src/pages/Admin.jsx; 20261231200000_production_admin_phase1_rbac.sql; test:admin-phase1 |
| 6 | Brute-force protection | PARTIAL | Owner: Turnstile site key and CAPTCHA enforcement | DO NOW | The widget exists, but protection is off unless the site key and Auth CAPTCHA are configured. | PARTIAL | src/components/Turnstile.jsx |
| 7 | Account enumeration protection | PARTIAL | None required now | SKIP FOR NOW | Client screens already show generic errors; live GoTrue wording is unverified. | PARTIAL | Login.jsx, Signup.jsx, ForgotPassword.jsx, VerifyCode.jsx |
| 8 | Account takeover protection | MISSING | No PR | BEFORE GROWTH/LAUNCH | No new-device detection; acceptable only while the user count stays tiny. | MISSING | No detection code on main. |
| 9 | Reauthentication | MISSING | No PR | BEFORE GROWTH/LAUNCH | No fresh-login gate before sensitive changes. | MISSING | No reauth UI; local secure_password_change is false. |
| 10 | Account recovery security | PARTIAL | Owner: MFA enrolment | DO NOW | Recovery is email-only until admin MFA is enrolled. | PARTIAL | ResetPassword.jsx |
| 11 | RBAC | PARTIAL | Already live: PR #47 | BEFORE GROWTH/LAUNCH | Roles exist and are tested; only one operator is needed now. | PARTIAL | admin_users.role; test:admin-phase1 |
| 12 | Permission-based authorization | PARTIAL | Already live: PR #47 | BEFORE GROWTH/LAUNCH | Admin RPCs check permissions at aal2; user paths still rely on RLS. | PARTIAL | admin_has_permission; test:admin-phase1 |
| 13 | Object-level authorization | PARTIAL | PR #58 then apply #55 SQL | DO NOW | Phase 0 narrowed photo reads, but #55 profile-row lockdown is not live. | PARTIAL | Phase 0 photos_select_authorized; #55 SQL STATUS NOT APPLIED |
| 14 | Ownership verification | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Own-row updates and photo folder checks exist; live grants still need a catalog check. | PARTIAL | users update grants; storage owner policies |
| 15 | Message authorization | PARTIAL | Already live: PR #46 | BEFORE GROWTH/LAUNCH | Bot-only insert trigger is live; SELECT policy is still not restated in production SQL. | PARTIAL | enforce_bot_only_messages; test:admin-phase0 |
| 16 | Profile access control | PARTIAL | PR #58 / #55 SQL | DO NOW | Phase 0b hid bio from other users. #55 frontend is on main, but its SQL is not live, and #55 would show bio to connected users. | PARTIAL | 20261231190000 phase 0b live; 20261231260000 NOT APPLIED |
| 17 | Administrative authorization | PARTIAL | Owner: MFA enrolment | DO NOW | Admin RPCs are permission-gated, but aal2 is not useful until TOTP is enabled and enrolled. | PARTIAL | Admin.jsx MFA gate; phase 1 SQL |
| 18 | Privilege escalation prevention | PARTIAL | Already live: PR #46 and #47 | BEFORE GROWTH/LAUNCH | Legacy admin functions are revoked and roles are assigned server-side. | PARTIAL | phase 0 revoke of admin_update_user_status; phase 1 roles |
| 19 | Deny-by-default | PARTIAL | PR #58 / #55 SQL | DO NOW | Several tables are locked, but signed-in users can still read granted columns of every active profile until #55 SQL applies. | PARTIAL | phase 0b policy still allows active-profile reads |
| 20 | Administrative action restrictions | PARTIAL | Already live: PR #51 | BEFORE GROWTH/LAUNCH | Suspend, restrict, and reactivate exist and are tested. | PARTIAL | admin_sanction_user; test:admin-phase2 |
| 21 | Session management | PARTIAL | Owner: confirm session settings | BEFORE GROWTH/LAUNCH | Supabase Auth is the session authority; dashboard timeouts are unverified. | PARTIAL | supabase-js session; AuthGuard getUser |
| 22 | Session expiration | NEEDS VERIFICATION | Owner: check JWT expiry and inactivity timeout | BEFORE GROWTH/LAUNCH | Timeouts are dashboard settings, not code. | NEEDS VERIFICATION | supabase/config.toml is local only |
| 23 | Session revocation | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Logout signs out the current session; global sign-out is only on the open PR. | PARTIAL | Settings.jsx signOut; PR #57 adds scope global |
| 24 | Logout invalidation | PARTIAL | PR #57 | SKIP FOR NOW | Current-session logout exists; global revoke is a small later improvement. | PARTIAL | Home.jsx and Settings.jsx |
| 25 | Device/session management | MISSING | PR #57 | SKIP FOR NOW | No session list; global sign-out on #57 is enough for a handful of users. | PARTIAL | No session list UI on main |
| 26 | Secure cookies | PARTIAL | None required now | SKIP FOR NOW | SPA stores the session in JS; CSP still allows unsafe-inline. | PARTIAL | supabase-js default storage |
| 27 | Access-token lifecycle | NEEDS VERIFICATION | Owner: check JWT expiry | BEFORE GROWTH/LAUNCH | Expiry is a dashboard setting. | NEEDS VERIFICATION | config.toml jwt_expiry is local |
| 28 | Refresh-token rotation | NEEDS VERIFICATION | Owner: confirm rotation is on | BEFORE GROWTH/LAUNCH | Rotation is a dashboard setting. | NEEDS VERIFICATION | config.toml local default only |
| 29 | Token revocation | PARTIAL | Owner: MFA and session settings | BEFORE GROWTH/LAUNCH | Logout and deletion revoke sessions; access JWTs last until expiry. | PARTIAL | signOut; request-account-deletion |
| 30 | Token reuse detection | NEEDS VERIFICATION | Owner: confirm reuse interval | BEFORE GROWTH/LAUNCH | Reuse detection is a dashboard setting. | NEEDS VERIFICATION | config.toml local only |
| 31 | Token verification | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Edge Functions call auth.getUser; no Fastify verifier exists or is needed yet. | PARTIAL | initiate-payment, send-notification, request-account-deletion |
| 32 | Password-change invalidation | NEEDS VERIFICATION | Owner: confirm session revoke on password change | BEFORE GROWTH/LAUNCH | Reset signs out locally; other-session revoke is an Auth setting. | NEEDS VERIFICATION | ResetPassword.jsx |
| 33 | HTTPS/TLS | IMPLEMENTED | None | SKIP FOR NOW | Live site already serves HTTPS and HSTS. | IMPLEMENTED | vercel.json and live response headers |
| 34 | Rate limiting | PARTIAL | PR #56 | DO NOW | Payment throttle exists; production message rate limit is still absent until #56 SQL is applied. | PARTIAL | initiate-payment 5/hour; PR #56 notes live messages have no rate trigger |
| 35 | CORS | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Allow-list exists, but unknown Origin still gets a fallback header until #57. | PARTIAL | initiate-payment corsFor on main |
| 36 | CSRF protection | NOT APPLICABLE | None | SKIP FOR NOW | Browser calls use bearer tokens, not cookie sessions. | NOT APPLICABLE | supabase-js Authorization header |
| 37 | XSS protection | PARTIAL | None required now | SKIP FOR NOW | React escapes text; CSP unsafe-inline remains. | PARTIAL | No dangerouslySetInnerHTML |
| 38 | SQL injection protection | PARTIAL | None required now | SKIP FOR NOW | Client uses supabase-js parameters. | PARTIAL | RPCs and supabase-js |
| 39 | NoSQL injection protection | NOT APPLICABLE | None | SKIP FOR NOW | No NoSQL store. | NOT APPLICABLE | Repo has no NoSQL client |
| 40 | Input validation | PARTIAL | PR #56 and #57 | BEFORE GROWTH/LAUNCH | Some server checks exist; campus and notification validation land in open PRs. | PARTIAL | payment phone checks; bio rules |
| 41 | Output validation | PARTIAL | PR #58 / #55 SQL | DO NOW | Contact columns stay withheld; profile field scope is not the #55 rule until that SQL applies. | PARTIAL | phase 0b column revokes; #55 get_profile_for_viewer not live |
| 42 | Security headers | PARTIAL | None required now | SKIP FOR NOW | Live CSP and HSTS exist; unsafe-inline remains. | PARTIAL | vercel.json |
| 43 | Error handling | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Auth screens are generic; some Edge and upload errors still leak internals on main. | PARTIAL | send-notification returns error.message on main |
| 44 | HTTP method restrictions | PARTIAL | None required now | SKIP FOR NOW | Deletion rejects non-POST; other functions rely on platform defaults. | PARTIAL | request-account-deletion |
| 45 | Request-size limits | NEEDS VERIFICATION | Owner: check platform body limits | SKIP FOR NOW | Platform limits are not in the repo. | NEEDS VERIFICATION | No app-level body cap |
| 46 | Pagination limits | PARTIAL | Already live: PR #52 and #53 | SKIP FOR NOW | Admin lists are paged; chat uses query limits. | PARTIAL | admin payment and user lists |
| 47 | SSRF protection | PARTIAL | None required now | SKIP FOR NOW | Functions call known provider hosts only. | PARTIAL | Daraja, IntaSend, OneSignal URLs |
| 48 | WAF | NEEDS VERIFICATION | Owner: check Vercel firewall | SKIP FOR NOW | WAF state is not in the repo. | NEEDS VERIFICATION | No WAF config in vercel.json |
| 49 | DDoS protection | PARTIAL | Owner: CAPTCHA | BEFORE GROWTH/LAUNCH | Platform DDoS exists; Auth CAPTCHA is still an owner action. | PARTIAL | Vercel/Supabase platform |
| 50 | API version security | MISSING | PR #57 inventory only | SKIP FOR NOW | Unused functions are listed on #57 but not deleted. | PARTIAL | PR #57 UNUSED_FUNCTIONS.md |
| 51 | Upload authentication | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Uploads use the user session and owner-folder policies. | PARTIAL | Photos.jsx; storage insert policy |
| 52 | Upload authorization | PARTIAL | Already live: PR #46 | BEFORE GROWTH/LAUNCH | Photo reads are no longer open to every signed-in user. | PARTIAL | photos_select_authorized; test:admin-phase0 |
| 53 | File-size restrictions | PARTIAL | PR #56 | DO NOW | Client caps at 5 MB; bucket limit is not live until #56 SQL. | PARTIAL | Photos.jsx; PR #56 SQL |
| 54 | File-type validation | PARTIAL | PR #56 | DO NOW | Client checks type; bucket MIME allow-list is not live until #56. | PARTIAL | Photos.jsx magic-byte checks |
| 55 | Magic-byte validation | PARTIAL | PR #56 | BEFORE GROWTH/LAUNCH | Client sniff can be skipped; bucket MIME is the server close. | PARTIAL | Photos.jsx sniffMagic |
| 56 | Filename randomization | PARTIAL | None required now | SKIP FOR NOW | Owner folder is the authorization boundary. | PARTIAL | PhotoUpload path userId/slot.jpg |
| 57 | Malware scanning | MISSING | No PR | SKIP FOR NOW | Profile images are re-encoded; scanning is not needed at this size. | MISSING | No scanner |
| 58 | Image processing security | PARTIAL | None required now | SKIP FOR NOW | Client resize to 1200px is enough for now. | PARTIAL | src/utils/imageResize.js |
| 59 | Private storage | PARTIAL | Owner: confirm bucket is private | DO NOW | Code expects a private bucket; live bucket flag is not re-checked here. | PARTIAL | photoUrls.js; phase 0 photo policies |
| 60 | Signed URLs | PARTIAL | None required now | SKIP FOR NOW | One-hour signed URLs are in use. | PARTIAL | src/lib/photoUrls.js |
| 61 | File access authorization | PARTIAL | PR #58 / #55 SQL | DO NOW | Phase 0 and phase 5 photo rules are live; #55 facial/full-body split is not. | PARTIAL | can_view_user_photos; #55 SQL not applied |
| 62 | File deletion authorization | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Owner delete policy and account-deletion storage cleanup exist. | PARTIAL | storage owner delete; storage-cleanup.ts |
| 63 | Metadata protection | PARTIAL | PR #57 | SKIP FOR NOW | JPEG re-encode likely drops EXIF; the proving test is only on #57. | PARTIAL | imageResize.js; PR #57 test-exif-strip |
| 64 | Upload abuse protection | MISSING | No PR | SKIP FOR NOW | Two photo slots limit volume for a handful of users. | MISSING | No upload quota |
| 65 | Data minimization | PARTIAL | None required now | SKIP FOR NOW | Current fields match the product; no new PII is needed. | PARTIAL | Profile and onboarding fields |
| 66 | Data classification | PARTIAL | PR #50 docs | SKIP FOR NOW | Classification doc exists on the audit branch, not as an enforced control. | PARTIAL | docs/security/DATA_CLASSIFICATION.md on PR #50 |
| 67 | Profile privacy | PARTIAL | PR #58 / #55 SQL | DO NOW | Phase 0b hid free text; #55 would narrow Discover to first name, age, and face, but that SQL is not live. | PARTIAL | phase 0b live; #55 not applied |
| 68 | Private messaging protection | PARTIAL | Already live: PR #46 and #49 | BEFORE GROWTH/LAUNCH | Chat is bot-only and phase 0b hid bio. #55 would show bio to connected users after SQL apply. | PARTIAL | bot-only trigger; phase 0b bio revoke |
| 69 | Personal information protection | PARTIAL | None required now | DO NOW | Contact reveal RPC exists; confirm live grants still withhold phone and email. | PARTIAL | get_unlocked_contacts |
| 70 | Location privacy | PARTIAL | PR #58 / #55 SQL | BEFORE GROWTH/LAUNCH | No GPS. residence_type stays on the live public projection until #55 SQL. | PARTIAL | phase 0b profiles_public includes residence_type |
| 71 | Data retention | PARTIAL | Owner: confirm periods in DATA_RETENTION.md | BEFORE GROWTH/LAUNCH | Deletion behaviour is coded; no age-based purge exists. | PARTIAL | DATA_RETENTION.md; account deletion SQL |
| 72 | Account deletion | PARTIAL | Owner: confirm deletion SQL and function are live | DO NOW | Code and tests exist; live apply was previously unverified and backups were not proven. | PARTIAL | request-account-deletion; ACCOUNT_DELETION_OUTSTANDING_VERIFICATION.md |
| 73 | Data export protection | MISSING | No PR | SKIP FOR NOW | No export feature; a handful of users can be handled manually if asked. | MISSING | No export RPC |
| 74 | Consent management | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Signup checkbox is not stored on main; #57 stores terms acceptance for email signup only. | PARTIAL | Signup.jsx checkbox; PR #57 terms columns |
| 75 | Data access restrictions | PARTIAL | Already live: PR #47 | BEFORE GROWTH/LAUNCH | Sensitive admin reads need permission, reason, and audit. | PARTIAL | admin_user_detail; admin_write_audit |
| 76 | Privacy-preserving notifications | PARTIAL | PR #56 | DO NOW | Main still sends caller-supplied push text. | PARTIAL | send-notification/index.ts on main |
| 77 | Privacy-safe analytics | PARTIAL | None required now | SKIP FOR NOW | PostHog session recording is off; Sentry drops PII. | PARTIAL | src/lib/analytics.js, sentry.js |
| 78 | Database access control | NEEDS VERIFICATION | Owner: confirm DB password holders and network rules | DO NOW | Direct DB access is not visible in code. | NEEDS VERIFICATION | No production DB URL in repo |
| 79 | Least-privilege database accounts | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Browser uses anon key; functions use service role. | PARTIAL | src/supabaseClient.js |
| 80 | Supabase RLS | PARTIAL | Owner: catalog check | DO NOW | Many tables have RLS in SQL, but users/messages RLS enablement is still not proven from this pass. | PARTIAL | audit_rls.sql; phase SQL does not re-enable users RLS |
| 81 | RLS policy testing | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Phase tests run in CI; the broader RLS audit script is only on #57. | PARTIAL | main CI admin and visibility tests |
| 82 | Service-role protection | PARTIAL | No PR for bundle scan | DO NOW | src/ has no service-role string; the built bundle is still unscanned. | PARTIAL | grep of src; no CI bundle check |
| 83 | Database encryption at rest | NEEDS VERIFICATION | Owner: confirm Supabase encryption | SKIP FOR NOW | Platform default; not visible in code. | NEEDS VERIFICATION | No repo evidence |
| 84 | Database encryption in transit | NEEDS VERIFICATION | Owner: confirm SSL enforcement | BEFORE GROWTH/LAUNCH | App uses HTTPS; direct DB SSL is unverified. | NEEDS VERIFICATION | Supabase HTTPS client |
| 85 | Network segmentation | NEEDS VERIFICATION | Owner: check DB network restrictions | BEFORE GROWTH/LAUNCH | Network rules are dashboard settings. | NEEDS VERIFICATION | config.toml local allow-all |
| 86 | Firewall rules | NEEDS VERIFICATION | Owner: check DB network restrictions | BEFORE GROWTH/LAUNCH | Same dashboard check as network segmentation. | NEEDS VERIFICATION | No production firewall file |
| 87 | Administrative interface protection | PARTIAL | Owner: MFA enrolment | DO NOW | /admin is permission-gated; MFA enrolment is still pending. | PARTIAL | Admin.jsx |
| 88 | Environment separation | PARTIAL | Owner: confirm Vercel env points at production | BEFORE GROWTH/LAUNCH | Staging and production refs are documented; live env mapping is unverified. | PARTIAL | docs name both project refs |
| 89 | Infrastructure patching | PARTIAL | PR #57 | SKIP FOR NOW | CI uses a lockfile; Dependabot config is only on #57. | PARTIAL | package-lock.json; no dependabot.yml on main |
| 90 | Secrets management | PARTIAL | Owner: confirm Edge secret names | DO NOW | Secrets belong in Edge/Vercel env; IntaSend secrets are still an owner action. | PARTIAL | functions read Deno.env |
| 91 | API-key protection | PARTIAL | Owner: rotate burned anon key | DO NOW | Frontend uses the anon key; historical anon key rotation is still pending. | PARTIAL | src/supabaseClient.js |
| 92 | Secret rotation | MISSING | Owner: rotate burned anon key | DO NOW | Rotation of the historical anon key is still an owner action. | PARTIAL | SECURITY-REPORT.md history note |
| 93 | Encryption-key management | NEEDS VERIFICATION | Owner: confirm JWT key access | BEFORE GROWTH/LAUNCH | JWT keys are Supabase-managed. | NEEDS VERIFICATION | No key file in repo |
| 94 | Encryption-key rotation | MISSING | No PR | SKIP FOR NOW | No rotation runbook beyond incident response docs. | MISSING | INCIDENT_RESPONSE.md on PR #50 |
| 95 | Sensitive-data encryption | MISSING | No PR | SKIP FOR NOW | Contacts rely on grants and RLS, which is enough at this size. | MISSING | column revokes |
| 96 | Password hashing | PARTIAL | Owner: password policy | BEFORE GROWTH/LAUNCH | Supabase hashes passwords; policy strength is unverified. | PARTIAL | Auth only |
| 97 | Secure random generation | PARTIAL | None required now | SKIP FOR NOW | Payment callback keys use crypto.randomUUID. | PARTIAL | initiate-payment |
| 98 | Secret leakage prevention | PARTIAL | Owner: GitHub secret scanning | DO NOW | .env is ignored; secret scanning is still an owner action. | PARTIAL |  .gitignore |
| 99 | Subscription security | NOT APPLICABLE | None | SKIP FOR NOW | No subscription product. | NOT APPLICABLE | Connect is one-shot |
| 100 | Payment verification | PARTIAL | Owner: IntaSend secrets; confirm WP2 SQL | DO NOW | M-Pesa ticket checks exist; IntaSend webhook is in repo and live per owner, but secrets are pending. WP2 headers still say not applied. | PARTIAL | payment-callback; intasend-webhook; test:admin-phase0 |
| 101 | Payment callback security | PARTIAL | Owner: IntaSend secrets | DO NOW | Daraja uses a per-intent ticket; IntaSend needs the challenge and secret key set. | PARTIAL | payment-callback ck; intasend challengeAccepted |
| 102 | Transaction integrity | PARTIAL | Owner: confirm WP2 constraints live | DO NOW | Unique receipt and conditional consume exist in code; WP2 apply is not proven by file headers. | PARTIAL | payment_intents unique txn; WP2 SQL STATUS NOT APPLIED |
| 103 | Idempotency | PARTIAL | Already live: PR #46 for IntaSend events | BEFORE GROWTH/LAUNCH | M-Pesa repeats are tested; IntaSend idempotency is in the phase 0 webhook. | PARTIAL | test:wp2-payments; intasend_webhook_events |
| 104 | Stage-purchase authorization | PARTIAL | Owner: confirm unlock RPCs live | DO NOW | Unlock RPCs exist; React is not the authority. | PARTIAL | complete_connect_unlock |
| 105 | Pair-bound purchase protection | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Connect requires pairing. | PARTIAL | initiate-payment users_are_paired |
| 106 | Coin-system protection | NOT APPLICABLE | None | SKIP FOR NOW | No coin balance UI. | NOT APPLICABLE | No coin client |
| 107 | Gift transaction protection | PARTIAL | Already live: PR #46 | BEFORE GROWTH/LAUNCH | Client gift inserts are revoked. | PARTIAL | phase 0 gift grant revoke |
| 108 | Business-rule enforcement | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Prices are server constants. | PARTIAL | initiate-payment PRICES |
| 109 | Admin transaction auditing | PARTIAL | Already live: PR #53 | BEFORE GROWTH/LAUNCH | Admin payment lists and reconcile exist and are tested. | PARTIAL | admin_reconcile_payment; test:admin-phase4 |
| 110 | Fraud detection | MISSING | No PR | SKIP FOR NOW | Purchase lock and review flags are enough for a handful of users. | MISSING | refund_review_required |
| 111 | User blocking | PARTIAL | None required now | BEFORE GROWTH/LAUNCH | Blocks stop messages and contact reveal. | PARTIAL | user_blocks; get_unlocked_contacts |
| 112 | User reporting | PARTIAL | Already live: PR #46 and #51 | BEFORE GROWTH/LAUNCH | Paired users can report; moderators have a queue. | PARTIAL | reports_insert_after_contact; admin_reports_queue |
| 113 | Moderation controls | PARTIAL | Already live: PR #51 and #54 | BEFORE GROWTH/LAUNCH | Queue, sanctions, and photo hide exist. | PARTIAL | admin_sanction_user; admin_hide_reported_content |
| 114 | Spam prevention | PARTIAL | PR #56 | DO NOW | Bot-only chat is live; message rate limit is not. | PARTIAL | TYPED_CHAT_ENABLED false; PR #56 |
| 115 | Harassment prevention | PARTIAL | Already live: PR #51 | SKIP FOR NOW | Block, report, and sanction cover a small user base. | PARTIAL | user_blocks; sanctions |
| 116 | Fake-account detection | PARTIAL | PR #56 | DO NOW | Email confirmation exists; campus_id is still client-writable on main. | PARTIAL | ProfileSetup.jsx writes campus_id |
| 117 | Account suspension | PARTIAL | Already live: PR #51 | BEFORE GROWTH/LAUNCH | Suspended users are excluded from Discover and matching. | PARTIAL | discover_candidates; user_is_restricted |
| 118 | Ban evasion controls | MISSING | No PR | SKIP FOR NOW | Not needed until repeat abuse appears. | MISSING | No device reuse check |
| 119 | Moderator permissions | PARTIAL | Already live: PR #47 | SKIP FOR NOW | Moderator role exists even if only the owner operates today. | PARTIAL | role moderator |
| 120 | Moderation audit trail | PARTIAL | Already live: PR #47 and #51 | BEFORE GROWTH/LAUNCH | Admin actions write append-only audit rows. | PARTIAL | admin_audit_log immutable |
| 121 | Structured logging | MISSING | No PR | SKIP FOR NOW | console.error is enough until traffic grows. | MISSING | Edge Function logs |
| 122 | Authentication logging | NEEDS VERIFICATION | Owner: confirm Auth log access | BEFORE GROWTH/LAUNCH | Auth logs are a dashboard feature. | NEEDS VERIFICATION | No app auth log table |
| 123 | Authorization logging | PARTIAL | Already live: PR #47 | SKIP FOR NOW | Denied admin attempts can be recorded; user RLS denials are not app-logged. | PARTIAL | admin_denied_audit |
| 124 | Admin audit trails | PARTIAL | Already live: PR #47 | BEFORE GROWTH/LAUNCH | Audit log is append-only and listable by super admin. | PARTIAL | admin_audit_list; test:admin-phase1 |
| 125 | Account-change auditing | MISSING | No PR | SKIP FOR NOW | Auth emails and dashboard logs are enough for now. | MISSING | No app account-change table |
| 126 | Session monitoring | MISSING | No PR | SKIP FOR NOW | Not needed at this user count. | MISSING | No session monitor |
| 127 | Payment auditing | PARTIAL | Already live: PR #53 | BEFORE GROWTH/LAUNCH | Receipts, review queue, and reconcile are in the admin panel. | PARTIAL | admin_payment_review_list |
| 128 | Upload monitoring | MISSING | No PR | SKIP FOR NOW | No upload abuse signal yet. | MISSING | No upload audit |
| 129 | Rate-limit monitoring | MISSING | No PR | SKIP FOR NOW | No traffic volume to monitor yet. | MISSING | No 429 dashboard |
| 130 | Security alerts | MISSING | No PR | BEFORE GROWTH/LAUNCH | No pager; owner checks logs manually. | MISSING | system_alerts exist but no paging |
| 131 | Log protection | NEEDS VERIFICATION | Owner: confirm who can read logs | BEFORE GROWTH/LAUNCH | Log access is a dashboard permission. | NEEDS VERIFICATION | No repo evidence |
| 132 | Sensitive-data redaction | PARTIAL | None required now | SKIP FOR NOW | Sentry drops PII; payment logs use intent ids. | PARTIAL | sentry.js beforeSend |
| 133 | Request correlation | MISSING | No PR | SKIP FOR NOW | No request IDs; not needed without a separate API. | MISSING | No request id |
| 134 | Log retention | NEEDS VERIFICATION | Owner: check provider log retention | SKIP FOR NOW | Retention is a provider setting. | NEEDS VERIFICATION | DATA_RETENTION.md notes unverified windows |
| 135 | Automated backups | NEEDS VERIFICATION | Owner: backups confirmation | DO NOW | Repo workflow is disabled; owner confirmation of provider backups is still pending. | PARTIAL | weekly-db-backup.yml disabled |
| 136 | Backup encryption | NEEDS VERIFICATION | Owner: backups confirmation | DO NOW | Encryption depends on the backup store the owner confirms. | PARTIAL | No backup artifact in repo |
| 137 | Backup access control | NEEDS VERIFICATION | Owner: backups confirmation | DO NOW | Who can download backups is not in code. | PARTIAL | No backup ACL in repo |
| 138 | Backup isolation | MISSING | Owner: backups confirmation | BEFORE GROWTH/LAUNCH | No isolated copy is documented. | MISSING | BACKUP_PREFLIGHT_REPORT.md |
| 139 | Backup retention | MISSING | Owner: backups confirmation | BEFORE GROWTH/LAUNCH | No confirmed retention period. | MISSING | workflow artifact 7 days if enabled |
| 140 | Restore testing | MISSING | No PR | DO NOW | No restore drill is recorded; confirmation of backups is not a restore test. | MISSING | ACCOUNT_DELETION_OUTSTANDING_VERIFICATION.md B3 |
| 141 | Recovery procedures | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Incident runbook exists on the audit branch; restore is still untested. | PARTIAL | INCIDENT_RESPONSE.md |
| 142 | Recovery objectives | MISSING | No PR | SKIP FOR NOW | RPO/RTO can wait until backups are confirmed. | MISSING | No RPO/RTO |
| 143 | Backup monitoring | MISSING | Owner: backups confirmation | BEFORE GROWTH/LAUNCH | No failed-backup alert is documented. | MISSING | No backup monitor |
| 144 | Dependency scanning | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Lockfile CI exists; Dependabot is only on the open PR. | PARTIAL | npm ci; PR #57 dependabot.yml |
| 145 | Lockfile integrity | IMPLEMENTED | None | SKIP FOR NOW | package-lock.json is committed and CI uses npm ci. | IMPLEMENTED | package-lock.json; ci.yml |
| 146 | Automated dependency updates | MISSING | PR #57 | SKIP FOR NOW | No Dependabot config on main. | PARTIAL | main has no .github/dependabot.yml |
| 147 | Secret scanning | MISSING | Owner: GitHub secret scanning | DO NOW | No secret scan in CI; enabling scanning is an owner action. | PARTIAL | ci.yml has no gitleaks |
| 148 | SAST | MISSING | No PR | SKIP FOR NOW | ESLint only; SAST can wait. | MISSING | eslint.config.js |
| 149 | DAST | MISSING | No PR | SKIP FOR NOW | No running-app scan; skip until growth. | MISSING | No DAST job |
| 150 | API security testing | PARTIAL | Already live tests on main | BEFORE GROWTH/LAUNCH | Payment and admin phase tests run in CI. | PARTIAL | test:wp2-payments; test:admin-phase0 |
| 151 | Authorization testing | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Users-update and phase tests run; broader RLS audit is on #57. | PARTIAL | test:users-update; test:relationship-visibility |
| 152 | Fuzz testing | MISSING | No PR | SKIP FOR NOW | Not needed at this size. | MISSING | No fuzz suite |
| 153 | Code review | PARTIAL | Owner: branch protection | DO NOW | PRs exist; required review is an owner GitHub setting. | PARTIAL | PR workflow |
| 154 | CI/CD security | PARTIAL | Owner: branch protection | DO NOW | CI permissions are read-only; production deploy protection is unverified. | PARTIAL | ci.yml permissions contents: read |
| 155 | Build integrity | NEEDS VERIFICATION | Owner: branch protection | DO NOW | Who can deploy is not in the repo. | PARTIAL | No CODEOWNERS |
| 156 | Security patch management | MISSING | No PR | SKIP FOR NOW | No written SLA; Dependabot on #57 is the practical start. | MISSING | No patch policy |
| 157 | Penetration testing | PARTIAL | No PR | SKIP FOR NOW | Old pentest report is stale; a new test can wait until growth. | PARTIAL | SECURITY-REPORT.md 2026-09-18 |
| 158 | Incident response plan | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Runbook is on the audit PR, not yet on main. | PARTIAL | docs/security/INCIDENT_RESPONSE.md |
| 159 | Credential compromise procedure | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Rotation steps are in the audit-branch runbook. | PARTIAL | INCIDENT_RESPONSE.md |
| 160 | Account takeover procedure | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Covered in the audit-branch runbook only. | PARTIAL | INCIDENT_RESPONSE.md |
| 161 | Data breach procedure | PARTIAL | PR #50 docs | DO NOW | ODPC 72-hour notice is documented on the audit branch; privacy contact is still a placeholder. | PARTIAL | INCIDENT_RESPONSE.md; Privacy.jsx INSERT PRIVACY EMAIL |
| 162 | Database compromise procedure | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Runbook covers grant revoke and restore; restore is untested. | PARTIAL | INCIDENT_RESPONSE.md |
| 163 | DDoS response procedure | PARTIAL | PR #50 docs | SKIP FOR NOW | Runbook exists; platform handles baseline traffic. | PARTIAL | INCIDENT_RESPONSE.md |
| 164 | Vulnerability response procedure | PARTIAL | PR #50 docs | SKIP FOR NOW | Documented on the audit branch only. | PARTIAL | INCIDENT_RESPONSE.md |
| 165 | Recovery procedure | PARTIAL | PR #50 docs | DO NOW | Runbook exists, but no proven backup restore. | PARTIAL | INCIDENT_RESPONSE.md; backup docs |
| 166 | Incident evidence preservation | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Runbook says export logs before rotation. | PARTIAL | INCIDENT_RESPONSE.md |
| 167 | Post-incident review | PARTIAL | PR #50 docs | SKIP FOR NOW | Review template exists on the audit branch. | PARTIAL | INCIDENT_RESPONSE.md |

## DO NOW items not covered by an open PR or a listed owner action

1. **WP2 payment SQL and `my_payment_status`.** File headers still say NOT APPLIED. Phase 4 admin payment screens being live does not prove those WP2 objects exist. Check the catalog; apply the existing WP2 production SQL if missing.
2. **RLS catalog check for `users` and `messages`.** Production SQL still does not record enabling RLS on those tables. Run `supabase/sql/audit_rls.sql` read-only.
3. **Service-role bundle scan.** No open PR greps the built frontend for the service-role key.
4. **Restore drill.** Backup confirmation is an owner action; an actual restore test is not covered by any open PR.
5. **Account-deletion live confirmation.** Deletion code exists; earlier verification could not prove production apply or backups.
6. **Privacy contact placeholder.** `Privacy.jsx` still says `[INSERT PRIVACY EMAIL]`, so a breach notice has no real contact.
7. **#55 frontend / SQL mismatch.** Main already ships the #55 frontend. Until #58 is merged and the visibility SQL applies, live screens may call functions production does not have. That close is PR #58 plus the owner apply step.

## NEEDS VERIFICATION checks

- Auth: leaked-password protection, CAPTCHA enforcement, JWT expiry, refresh rotation, reuse interval, session timeouts, password-change revoke, TOTP enabled, admin enrolled.
- Database: `relrowsecurity` and policies for `users` and `messages`; WP2 tables/RPCs; `get_match_contact` absent; #55 functions absent until #58 SQL applies.
- Storage: `user-photos` private flag; bucket size/MIME until #56 SQL applies.
- Secrets: IntaSend secret and challenge present; service role absent from Vercel frontend env.
- Platform: backup list and restore test; DB SSL and network restrictions; log access and retention; GitHub branch protection.

## What changed since the first audit

- Live admin phases added RBAC, MFA gate, sanctions, payment admin tools, and tighter photo/report/payment grants.
- Phase 0b hid bio and prompts from other users.
- IntaSend webhook source is now in the repository and verifies challenge plus invoice lookup; secrets remain an owner action.
- PR #55 is merged in git but not live in the database.
- Open PRs #56 and #57 cover several earlier backlog items and are not live.

Original baseline counts, for history only: IMPLEMENTED 2, PARTIAL 97, MISSING 44, NOT APPLICABLE 4, NEEDS VERIFICATION 20.
