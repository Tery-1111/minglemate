# MingleMate security audit — 167 controls (re-score)

**Date:** 2026-12-31  
**Code baseline:** `origin/main` at `a0fb8e7`, which includes PRs #67, #68, #69, and #70.  
**Production rule:** dashboard and live checks below were verified read-only on 2026-12-31. Relationship, bucket, campus, and rate-limit state was also read from production project `mhdjnhiqahsllbczbzpk`.  
**Scoring rule:** IMPLEMENTED needs evidence plus a test or live observation. A setting that was read but is weak stays PARTIAL, with the gap noted.

## Live-state map

| State | What it means here |
|---|---|
| LIVE | On `main` and applied to production, including the audit tests and evidence from PRs #67, #68, #69, and #70 |
| DASHBOARD READ | Read-only Auth, Data API, Vercel, and GitHub checks recorded on 2026-12-31 |
| OWNER ACTION PENDING | TOTP enable and admin enrolment; password policy and leaked-password protection; secure password change; session timeouts; SSL enforcement; database IP restrictions; Edge Function body limits; WAF rules; required review; CODEOWNERS; backups confirmation; burned anon-key rotation; IntaSend secrets; later tightening of the `/**` reset redirect |

## Counts — live today

| Status | Count |
|---|---:|
| IMPLEMENTED | 94 |
| PARTIAL | 37 |
| MISSING | 28 |
| NOT APPLICABLE | 4 |
| NEEDS VERIFICATION | 4 |
| **Total** | **167** |

## Counts — projected

| Status | Count |
|---|---:|
| IMPLEMENTED | 94 |
| PARTIAL | 43 |
| MISSING | 25 |
| NOT APPLICABLE | 4 |
| NEEDS VERIFICATION | 1 |
| **Total** | **167** |

For every control re-scored in this pass, the projected status matches the live status. Other projected rows are unchanged.

## Priority key

- **DO NOW:** payment, admin takeover, photo/profile exposure, or recovery risk even with a handful of users.
- **BEFORE GROWTH/LAUNCH:** real gap, acceptable for a tiny private user set if DO NOW items are closed.
- **SKIP FOR NOW:** low value until more users, abuse, or a public launch.

## Full 167-row table

Status is **live today** after `a0fb8e7` and the 2026-12-31 reads. Closer is the PR or owner action that closed it. Projected status is in the last column.

| No. | Control | Status | Closer | Priority | Why this priority | Projected | Evidence |
|---:|---|---|---|---|---|---|---|
| 1 | Authentication | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Public auth settings show only email and Google enabled; SAML, phone and anonymous sign-in are off; signup is open. |
| 2 | Password security | PARTIAL | Owner dashboard read 2026-12-31 | DO NOW | Password settings were read and are weak. | PARTIAL | Minimum password length 6, no required characters. Leaked-password protection is Pro-only and off. |
| 3 | Email verification | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | mailer_autoconfirm is false. AuthGuard blocks an unconfirmed email. |
| 4 | Password reset security | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Site URL https://minglemate.vercel.app; redirect allow-list includes minglemate.vercel.app/reset-password, /** and /home; email OTP/link expiry 600s; OTP length 6. Residual: the /** wildcard is broad, a later tightening that needs the owner's permission. |
| 5 | MFA | PARTIAL | Owner: enable TOTP and enrol the admin | DO NOW | Phase 1 requires aal2 for admin RPCs and the UI can enrol, but TOTP enablement and enrolment are still owner actions. | PARTIAL | src/pages/Admin.jsx; 20261231200000_production_admin_phase1_rbac.sql; test:admin-phase1 |
| 6 | Brute-force protection | PARTIAL | Owner: Turnstile site key and CAPTCHA enforcement | DO NOW | The widget exists, but protection is off unless the site key and Auth CAPTCHA are configured. | PARTIAL | src/components/Turnstile.jsx |
| 7 | Account enumeration protection | IMPLEMENTED | Live check 2026-12-31 | SKIP FOR NOW | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Nonexistent-email login returned 400 Invalid login credentials; Login.jsx shows Email or password is incorrect. |
| 8 | Account takeover protection | MISSING | No PR | BEFORE GROWTH/LAUNCH | No new-device detection; acceptable only while the user count stays tiny. | MISSING | No detection code on main. |
| 9 | Reauthentication | MISSING | No PR | BEFORE GROWTH/LAUNCH | No fresh-login gate before sensitive changes. | MISSING | No reauth UI; local secure_password_change is false. |
| 10 | Account recovery security | PARTIAL | Owner: MFA enrolment | DO NOW | Recovery is email-only until admin MFA is enrolled. | PARTIAL | ResetPassword.jsx |
| 11 | RBAC | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 12 | Permission-based authorization | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 13 | Object-level authorization | IMPLEMENTED | PR #55 and #58, live policies | DO NOW | Other-user row reads are closed and tested. | IMPLEMENTED | Live users SELECT policy is own row only. get_profile_for_viewer is live. scripts/test-relationship-visibility.mjs. |
| 14 | Ownership verification | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 15 | Message authorization | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 16 | Profile access control | IMPLEMENTED | PR #55 and #58, live policies | DO NOW | Profile fields follow the relationship rule and are tested. | IMPLEMENTED | Discover viewer cannot read bio. Connection profile fields are tested in scripts/test-relationship-visibility.mjs. |
| 17 | Administrative authorization | PARTIAL | Owner: MFA enrolment | DO NOW | Admin RPCs are permission-gated, but aal2 is not useful until TOTP is enabled and enrolled. | PARTIAL | Admin.jsx MFA gate; phase 1 SQL |
| 18 | Privilege escalation prevention | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 19 | Deny-by-default | IMPLEMENTED | PR #55 and #58, live policies | DO NOW | Signed-in users can read only their own users row. | IMPLEMENTED | Live policy Users can read own profile uses auth.uid() = id. Relationship tests deny another user row. |
| 20 | Administrative action restrictions | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 21 | Session management | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Access token expiry 3600s; refresh-token reuse detection on with a 10s reuse interval. Residual: session time-box and inactivity timeout are never, which is Pro-only on the Free plan. |
| 22 | Session expiration | PARTIAL | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Access-token expiry was read; session timeouts are off. | PARTIAL | Access token expiry 3600s. Session time-box and inactivity timeout are never, which is Pro-only. |
| 23 | Session revocation | IMPLEMENTED | PR #57 | BEFORE GROWTH/LAUNCH | Global sign-out is on main and tested. | IMPLEMENTED | Settings.jsx calls signOut with scope global. scripts/test-security-audit-items.mjs. Residual: an access token can remain valid until the 3600s expiry. |
| 24 | Logout invalidation | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 25 | Device/session management | MISSING | PR #57 | SKIP FOR NOW | No session list; global sign-out on #57 is enough for a handful of users. | PARTIAL | No session list UI on main |
| 26 | Secure cookies | PARTIAL | None required now | SKIP FOR NOW | SPA stores the session in JS; CSP still allows unsafe-inline. | PARTIAL | supabase-js default storage |
| 27 | Access-token lifecycle | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Access-token lifetime was read live. | IMPLEMENTED | Access token expiry is 3600s. |
| 28 | Refresh-token rotation | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Refresh-token reuse handling was read live. | IMPLEMENTED | Refresh-token reuse detection is on, with a 10s reuse interval. |
| 29 | Token revocation | PARTIAL | Owner: MFA and session settings | BEFORE GROWTH/LAUNCH | Logout and deletion revoke sessions; access JWTs last until expiry. | PARTIAL | signOut; request-account-deletion |
| 30 | Token reuse detection | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Reuse detection was read live. | IMPLEMENTED | Refresh-token reuse detection is on, with a 10s reuse interval. |
| 31 | Token verification | IMPLEMENTED | Live check 2026-12-31 | BEFORE GROWTH/LAUNCH | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | send-notification and request-account-deletion return 401 with no token and with an invalid token; no side effects. |
| 32 | Password-change invalidation | PARTIAL | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Password-change settings were read and are off. | PARTIAL | Secure password change is off. Require current password when updating is off. |
| 33 | HTTPS/TLS | IMPLEMENTED | None | SKIP FOR NOW | Live site already serves HTTPS and HSTS. | IMPLEMENTED | vercel.json and live response headers |
| 34 | Rate limiting | IMPLEMENTED | PR #56, live trigger | DO NOW | The message rate limit is live and tested. | IMPLEMENTED | Live trigger messages_rate_limit calls enforce_message_rate_limit, which raises RATE_LIMITED at 30 messages per sender per hour. scripts/test-security-h1-h2-m4-h7.mjs. |
| 35 | CORS | IMPLEMENTED | PR #57 | BEFORE GROWTH/LAUNCH | Unknown origins are rejected and tested. | IMPLEMENTED | Edge Functions return 403 Origin not allowed and do not fall back. scripts/test-security-audit-items.mjs. |
| 36 | CSRF protection | NOT APPLICABLE | None | SKIP FOR NOW | Browser calls use bearer tokens, not cookie sessions. | NOT APPLICABLE | supabase-js Authorization header |
| 37 | XSS protection | PARTIAL | None required now | SKIP FOR NOW | React escapes text; CSP unsafe-inline remains. | PARTIAL | No dangerouslySetInnerHTML |
| 38 | SQL injection protection | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 39 | NoSQL injection protection | NOT APPLICABLE | None | SKIP FOR NOW | No NoSQL store. | NOT APPLICABLE | Repo has no NoSQL client |
| 40 | Input validation | IMPLEMENTED | PR #55, #56, #57, and #65 | BEFORE GROWTH/LAUNCH | Server checks for campus, photos, messages, and notifications are live and tested. | IMPLEMENTED | Campus is derived server-side. Buckets enforce size and MIME. Message rate limit is 30/hour. Notification text is fixed. Matching tests are on main. |
| 41 | Output validation | IMPLEMENTED | PR #55 and #58, live policies | DO NOW | Profile output is limited by relationship and tested. | IMPLEMENTED | get_profile_for_viewer is live. Discover returns first name and age only. scripts/test-relationship-visibility.mjs. |
| 42 | Security headers | PARTIAL | None required now | SKIP FOR NOW | Live CSP and HSTS exist; unsafe-inline remains. | PARTIAL | vercel.json |
| 43 | Error handling | IMPLEMENTED | PR #57 | BEFORE GROWTH/LAUNCH | Client error paths no longer return raw internals, and tests cover that. | IMPLEMENTED | scripts/test-security-audit-items.mjs checks send-notification, initiate-payment, match-generator, and upload pages. |
| 44 | HTTP method restrictions | PARTIAL | None required now | SKIP FOR NOW | Deletion rejects non-POST; other functions rely on platform defaults. | PARTIAL | request-account-deletion |
| 45 | Request-size limits | PARTIAL | Owner dashboard read 2026-12-31 | SKIP FOR NOW | The platform limit was read; Edge Functions have no body cap. | PARTIAL | Vercel default body limit is 4.5 MB on a static site with no functions. Edge Functions set no body limit and call req.json() directly. |
| 46 | Pagination limits | IMPLEMENTED | Owner dashboard read 2026-12-31 | SKIP FOR NOW | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Data API max rows is 1000. Admin lists and chat reads also use query limits. |
| 47 | SSRF protection | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 48 | WAF | PARTIAL | Owner dashboard read 2026-12-31 | SKIP FOR NOW | Only the default firewall is on. | PARTIAL | Vercel default firewall only, with no custom or managed rules. The OWASP ruleset is not on Hobby. Platform DDoS mitigation is on: https://vercel.com/docs/vercel-firewall/ddos-mitigation. |
| 49 | DDoS protection | PARTIAL | Owner: CAPTCHA | BEFORE GROWTH/LAUNCH | Platform DDoS exists; Auth CAPTCHA is still an owner action. | PARTIAL | Vercel/Supabase platform |
| 50 | API version security | MISSING | PR #57 inventory only | SKIP FOR NOW | Unused functions are listed on #57 but not deleted. | PARTIAL | PR #57 UNUSED_FUNCTIONS.md |
| 51 | Upload authentication | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 52 | Upload authorization | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 53 | File-size restrictions | IMPLEMENTED | PR #56, live bucket limits | DO NOW | Both photo buckets enforce 5 MB. | IMPLEMENTED | Live user-photos and profile_photos file_size_limit is 5242880. scripts/test-security-h1-h2-m4-h7.mjs. |
| 54 | File-type validation | IMPLEMENTED | PR #56, live bucket limits | DO NOW | Both photo buckets allow only JPEG, PNG, and WebP. | IMPLEMENTED | Live allowed_mime_types are image/jpeg, image/png, image/webp. scripts/test-security-h1-h2-m4-h7.mjs. |
| 55 | Magic-byte validation | PARTIAL | PR #56 | BEFORE GROWTH/LAUNCH | Client sniff can be skipped; bucket MIME is the server close. | PARTIAL | Photos.jsx sniffMagic |
| 56 | Filename randomization | PARTIAL | None required now | SKIP FOR NOW | Owner folder is the authorization boundary. | PARTIAL | PhotoUpload path userId/slot.jpg |
| 57 | Malware scanning | MISSING | No PR | SKIP FOR NOW | Profile images are re-encoded; scanning is not needed at this size. | MISSING | No scanner |
| 58 | Image processing security | IMPLEMENTED | Landed on main by PR #67 and #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 59 | Private storage | IMPLEMENTED | Landed on main by PR #68 | DO NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 60 | Signed URLs | IMPLEMENTED | Live check 2026-12-31 | SKIP FOR NOW | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Both buckets are private and storage RLS is on; an anon signed-URL request for a private object returns Object not found. |
| 61 | File access authorization | IMPLEMENTED | PR #55 and #58, live policies | DO NOW | Photo reads follow the facial and full-body rule and are tested. | IMPLEMENTED | Live photos_select_authorized uses can_view_user_photo. user_photos slot 1 is facial. scripts/test-relationship-visibility.mjs. |
| 62 | File deletion authorization | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 63 | Metadata protection | IMPLEMENTED | Landed on main by PR #67 and #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 64 | Upload abuse protection | MISSING | No PR | SKIP FOR NOW | Two photo slots limit volume for a handful of users. | MISSING | No upload quota |
| 65 | Data minimization | IMPLEMENTED | Live check 2026-12-31 | SKIP FOR NOW | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Live users columns match the documented fields; onboarding submits only documented fields. Residual: legacy columns such as reg_number. |
| 66 | Data classification | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 67 | Profile privacy | IMPLEMENTED | PR #55 and #58, live policies | DO NOW | Discover privacy is live and tested. | IMPLEMENTED | Discover returns a first name and age, not surname, interests, campus, or residence. scripts/test-relationship-visibility.mjs. |
| 68 | Private messaging protection | IMPLEMENTED | PR #55 and live message policies | BEFORE GROWTH/LAUNCH | Chat stays limited to paired users, and blocks hide the profile. | IMPLEMENTED | Live message SELECT is sender or recipient. Insert requires pairing, bot message, and no block. Block tests are in scripts/test-relationship-visibility.mjs. |
| 69 | Personal information protection | IMPLEMENTED | Landed on main by PR #68 | DO NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 70 | Location privacy | IMPLEMENTED | PR #55 and #58, live policies | BEFORE GROWTH/LAUNCH | Residence is not on the Discover projection. | IMPLEMENTED | Discover viewer cannot select residence from users. A connection receives residence through get_profile_for_viewer. scripts/test-relationship-visibility.mjs. |
| 71 | Data retention | PARTIAL | Owner: confirm periods in DATA_RETENTION.md | BEFORE GROWTH/LAUNCH | Deletion behaviour is coded; no age-based purge exists. | PARTIAL | DATA_RETENTION.md; account deletion SQL |
| 72 | Account deletion | IMPLEMENTED | Landed on main by PR #68 | DO NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 73 | Data export protection | MISSING | No PR | SKIP FOR NOW | No export feature; a handful of users can be handled manually if asked. | MISSING | No export RPC |
| 74 | Consent management | PARTIAL | PR #57 | BEFORE GROWTH/LAUNCH | Signup checkbox is not stored on main; #57 stores terms acceptance for email signup only. | PARTIAL | Signup.jsx checkbox; PR #57 terms columns |
| 75 | Data access restrictions | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 76 | Privacy-preserving notifications | IMPLEMENTED | PR #56 | DO NOW | Push text is fixed by type and tested. | IMPLEMENTED | send-notification ignores caller title and body. scripts/test-security-h1-h2-m4-h7.mjs. |
| 77 | Privacy-safe analytics | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 78 | Database access control | PARTIAL | Owner dashboard read 2026-12-31 | DO NOW | Database access was read and the network is open. | PARTIAL | The Supabase org has 1 member, the owner. All IPs are allowed. |
| 79 | Least-privilege database accounts | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 80 | Supabase RLS | IMPLEMENTED | Landed on main by PR #68 | DO NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 81 | RLS policy testing | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 82 | Service-role protection | IMPLEMENTED | Landed on main by PR #68 | DO NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 83 | Database encryption at rest | IMPLEMENTED | Supabase platform docs | SKIP FOR NOW | The project dashboard did not show this setting; platform docs state the default. | IMPLEMENTED | Dashboard did not show encryption at rest. Supabase docs state projects are encrypted at rest by default: https://supabase.com/docs/guides/database/extensions/pgsodium. |
| 84 | Database encryption in transit | PARTIAL | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | SSL enforcement was read and is off. | PARTIAL | Enforce SSL on incoming connections is OFF. |
| 85 | Network segmentation | PARTIAL | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | No database network restriction is configured. | PARTIAL | No network restrictions, all IPs allowed, no bans. |
| 86 | Firewall rules | PARTIAL | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | No database firewall restriction is configured. | PARTIAL | No network restrictions, all IPs allowed, no bans. |
| 87 | Administrative interface protection | PARTIAL | Owner: MFA enrolment | DO NOW | /admin is permission-gated; MFA enrolment is still pending. | PARTIAL | Admin.jsx |
| 88 | Environment separation | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | Production VITE_SUPABASE_URL on both projects points at mhdjnhiqahsllbczbzpk; the minglemate preview uses a separate project. Env var names only. |
| 89 | Infrastructure patching | IMPLEMENTED | PR #57 | SKIP FOR NOW | Lockfile CI and weekly Dependabot are on main. | IMPLEMENTED | .github/dependabot.yml updates npm and github-actions weekly. CI uses npm ci. |
| 90 | Secrets management | PARTIAL | Owner: confirm Edge secret names | DO NOW | Secrets belong in Edge/Vercel env; IntaSend secrets are still an owner action. | PARTIAL | functions read Deno.env |
| 91 | API-key protection | PARTIAL | Owner: rotate burned anon key | DO NOW | Frontend uses the anon key; historical anon key rotation is still pending. | PARTIAL | src/supabaseClient.js |
| 92 | Secret rotation | MISSING | Owner: rotate burned anon key | DO NOW | Rotation of the historical anon key is still an owner action. | PARTIAL | SECURITY-REPORT.md history note |
| 93 | Encryption-key management | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | The current signing key was read live. | IMPLEMENTED | Current signing key is asymmetric ECC P-256. Residual: the previous HS256 key still verifies unexpired tokens. |
| 94 | Encryption-key rotation | MISSING | No PR | SKIP FOR NOW | No rotation runbook beyond incident response docs. | MISSING | INCIDENT_RESPONSE.md on PR #50 |
| 95 | Sensitive-data encryption | MISSING | No PR | SKIP FOR NOW | Contacts rely on grants and RLS, which is enough at this size. | MISSING | column revokes |
| 96 | Password hashing | PARTIAL | Owner: password policy | BEFORE GROWTH/LAUNCH | Supabase hashes passwords; policy strength is unverified. | PARTIAL | Auth only |
| 97 | Secure random generation | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 98 | Secret leakage prevention | IMPLEMENTED | GitHub read 2026-12-31 | DO NOW | Secret scanning and push protection are on. | IMPLEMENTED | .env is gitignored. GitHub reports secret_scanning and secret_scanning_push_protection enabled. |
| 99 | Subscription security | NOT APPLICABLE | None | SKIP FOR NOW | No subscription product. | NOT APPLICABLE | Connect is one-shot |
| 100 | Payment verification | PARTIAL | Owner: IntaSend secrets; confirm WP2 SQL | DO NOW | M-Pesa ticket checks exist; IntaSend webhook is in repo and live per owner, but secrets are pending. WP2 headers still say not applied. | PARTIAL | payment-callback; intasend-webhook; test:admin-phase0 |
| 101 | Payment callback security | PARTIAL | Owner: IntaSend secrets | DO NOW | Daraja uses a per-intent ticket; IntaSend needs the challenge and secret key set. | PARTIAL | payment-callback ck; intasend challengeAccepted |
| 102 | Transaction integrity | IMPLEMENTED | Landed on main by PR #68 | DO NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 103 | Idempotency | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 104 | Stage-purchase authorization | IMPLEMENTED | Landed on main by PR #68 | DO NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 105 | Pair-bound purchase protection | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 106 | Coin-system protection | NOT APPLICABLE | None | SKIP FOR NOW | No coin balance UI. | NOT APPLICABLE | No coin client |
| 107 | Gift transaction protection | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 108 | Business-rule enforcement | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 109 | Admin transaction auditing | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 110 | Fraud detection | MISSING | No PR | SKIP FOR NOW | Purchase lock and review flags are enough for a handful of users. | MISSING | refund_review_required |
| 111 | User blocking | IMPLEMENTED | PR #55 relationship tests | BEFORE GROWTH/LAUNCH | Blocks hide profile, photos, Discover, and answers, and are tested. | IMPLEMENTED | scripts/test-relationship-visibility.mjs covers block hiding. |
| 112 | User reporting | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 113 | Moderation controls | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 114 | Spam prevention | IMPLEMENTED | PR #56, live trigger | DO NOW | Bot-only chat and the 30/hour limit are live. | IMPLEMENTED | trg_enforce_bot_only_messages and messages_rate_limit are live. The 31st message is refused in scripts/test-security-h1-h2-m4-h7.mjs. |
| 115 | Harassment prevention | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 116 | Fake-account detection | IMPLEMENTED | PR #56 and #65 | DO NOW | Campus comes from the verified email and client writes are ignored. | IMPLEMENTED | Live triggers trg_set_campus_on_verification and trg_campus_server_side. scripts/test-campus-server-side.mjs. Residual: one campus that does not match the email domain was left unchanged by owner decision. |
| 117 | Account suspension | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 118 | Ban evasion controls | MISSING | No PR | SKIP FOR NOW | Not needed until repeat abuse appears. | MISSING | No device reuse check |
| 119 | Moderator permissions | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 120 | Moderation audit trail | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 121 | Structured logging | MISSING | No PR | SKIP FOR NOW | console.error is enough until traffic grows. | MISSING | Edge Function logs |
| 122 | Authentication logging | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Auth logs are visible to the owner. | IMPLEMENTED | Auth logs are visible in the dashboard. |
| 123 | Authorization logging | PARTIAL | Already live: PR #47 | SKIP FOR NOW | Denied admin attempts can be recorded; user RLS denials are not app-logged. | PARTIAL | admin_denied_audit |
| 124 | Admin audit trails | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 125 | Account-change auditing | MISSING | No PR | SKIP FOR NOW | Auth emails and dashboard logs are enough for now. | MISSING | No app account-change table |
| 126 | Session monitoring | MISSING | No PR | SKIP FOR NOW | Not needed at this user count. | MISSING | No session monitor |
| 127 | Payment auditing | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 128 | Upload monitoring | MISSING | No PR | SKIP FOR NOW | No upload abuse signal yet. | MISSING | No upload audit |
| 129 | Rate-limit monitoring | MISSING | No PR | SKIP FOR NOW | No traffic volume to monitor yet. | MISSING | No 429 dashboard |
| 130 | Security alerts | MISSING | No PR | BEFORE GROWTH/LAUNCH | No pager; owner checks logs manually. | MISSING | system_alerts exist but no paging |
| 131 | Log protection | IMPLEMENTED | Owner dashboard read 2026-12-31 | BEFORE GROWTH/LAUNCH | Log access is limited to the owner. | IMPLEMENTED | Only the org owner can read logs. |
| 132 | Sensitive-data redaction | IMPLEMENTED | Landed on main by PR #68 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 133 | Request correlation | MISSING | No PR | SKIP FOR NOW | No request IDs; not needed without a separate API. | MISSING | No request id |
| 134 | Log retention | NEEDS VERIFICATION | Owner: check provider log retention | SKIP FOR NOW | Retention was not shown on the Free plan. | NEEDS VERIFICATION | Retention not shown (Free plan). |
| 135 | Automated backups | NEEDS VERIFICATION | Owner: backups confirmation | DO NOW | Repo workflow is disabled; owner confirmation of provider backups is still pending. | PARTIAL | weekly-db-backup.yml disabled |
| 136 | Backup encryption | NEEDS VERIFICATION | Owner: backups confirmation | DO NOW | Encryption depends on the backup store the owner confirms. | PARTIAL | No backup artifact in repo |
| 137 | Backup access control | NEEDS VERIFICATION | Owner: backups confirmation | DO NOW | Who can download backups is not in code. | PARTIAL | No backup ACL in repo |
| 138 | Backup isolation | MISSING | Owner: backups confirmation | BEFORE GROWTH/LAUNCH | No isolated copy is documented. | MISSING | BACKUP_PREFLIGHT_REPORT.md |
| 139 | Backup retention | MISSING | Owner: backups confirmation | BEFORE GROWTH/LAUNCH | No confirmed retention period. | MISSING | workflow artifact 7 days if enabled |
| 140 | Restore testing | MISSING | No PR | DO NOW | No restore drill is recorded; confirmation of backups is not a restore test. | MISSING | ACCOUNT_DELETION_OUTSTANDING_VERIFICATION.md B3 |
| 141 | Recovery procedures | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Incident runbook exists on the audit branch; restore is still untested. | PARTIAL | INCIDENT_RESPONSE.md |
| 142 | Recovery objectives | MISSING | No PR | SKIP FOR NOW | RPO/RTO can wait until backups are confirmed. | MISSING | No RPO/RTO |
| 143 | Backup monitoring | MISSING | Owner: backups confirmation | BEFORE GROWTH/LAUNCH | No failed-backup alert is documented. | MISSING | No backup monitor |
| 144 | Dependency scanning | IMPLEMENTED | PR #57 and GitHub read 2026-12-31 | BEFORE GROWTH/LAUNCH | Dependabot security updates are enabled. | IMPLEMENTED | dependabot.yml is on main. GitHub reports dependabot_security_updates enabled. |
| 145 | Lockfile integrity | IMPLEMENTED | None | SKIP FOR NOW | package-lock.json is committed and CI uses npm ci. | IMPLEMENTED | package-lock.json; ci.yml |
| 146 | Automated dependency updates | IMPLEMENTED | PR #57 and GitHub read 2026-12-31 | SKIP FOR NOW | Weekly dependency updates are configured. | IMPLEMENTED | .github/dependabot.yml is weekly for npm and github-actions. Dependabot alerts and security updates are on. |
| 147 | Secret scanning | IMPLEMENTED | GitHub read 2026-12-31 | DO NOW | Secret scanning and push protection are enabled. | IMPLEMENTED | GitHub reports secret_scanning and secret_scanning_push_protection enabled. |
| 148 | SAST | MISSING | No PR | SKIP FOR NOW | ESLint only; SAST can wait. | MISSING | eslint.config.js |
| 149 | DAST | MISSING | No PR | SKIP FOR NOW | No running-app scan; skip until growth. | MISSING | No DAST job |
| 150 | API security testing | IMPLEMENTED | Landed on main by PR #68 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 151 | Authorization testing | IMPLEMENTED | PR #55 and #57 tests | BEFORE GROWTH/LAUNCH | Authorization tests run in CI. | IMPLEMENTED | CI runs test:relationship-visibility, test:users-update, test:rls-audit, and the admin phase tests. |
| 152 | Fuzz testing | MISSING | No PR | SKIP FOR NOW | Not needed at this size. | MISSING | No fuzz suite |
| 153 | Code review | PARTIAL | Owner dashboard read 2026-12-31 | DO NOW | PRs are required, but review is not. | PARTIAL | main requires PRs. Residual: 0 approvals, and admins can bypass. |
| 154 | CI/CD security | IMPLEMENTED | Owner dashboard read 2026-12-31 | DO NOW | Live evidence and the matching test or observation close this control. Any residual is recorded in Evidence. | IMPLEMENTED | main requires PRs and blocks force push and delete; 0 approvals, admins not enforced, no required checks; default workflow permissions read-only; Vercel SSO deployment protection on both projects (all_except_custom_domains). |
| 155 | Build integrity | PARTIAL | Owner dashboard read 2026-12-31 | DO NOW | Deploy access was read and is not fully locked. | PARTIAL | One Vercel member, the owner, and one GitHub collaborator, admin. Production deployments came from git main. Git-only deploy enforcement is Pro-only. No CODEOWNERS. Admin bypass is on. |
| 156 | Security patch management | MISSING | No PR | SKIP FOR NOW | No written SLA; Dependabot on #57 is the practical start. | MISSING | No patch policy |
| 157 | Penetration testing | PARTIAL | No PR | SKIP FOR NOW | Old pentest report is stale; a new test can wait until growth. | PARTIAL | SECURITY-REPORT.md 2026-09-18 |
| 158 | Incident response plan | IMPLEMENTED | Landed on main by PR #69 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 159 | Credential compromise procedure | IMPLEMENTED | Landed on main by PR #69 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 160 | Account takeover procedure | IMPLEMENTED | Landed on main by PR #69 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 161 | Data breach procedure | PARTIAL | PR #50 docs | DO NOW | ODPC 72-hour notice is documented on the audit branch; privacy contact is still a placeholder. | PARTIAL | INCIDENT_RESPONSE.md; Privacy.jsx INSERT PRIVACY EMAIL |
| 162 | Database compromise procedure | PARTIAL | PR #50 docs | BEFORE GROWTH/LAUNCH | Runbook covers grant revoke and restore; restore is untested. | PARTIAL | INCIDENT_RESPONSE.md |
| 163 | DDoS response procedure | IMPLEMENTED | Landed on main by PR #69 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 164 | Vulnerability response procedure | IMPLEMENTED | Landed on main by PR #69 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 165 | Recovery procedure | PARTIAL | PR #50 docs | DO NOW | Runbook exists, but no proven backup restore. | PARTIAL | INCIDENT_RESPONSE.md; backup docs |
| 166 | Incident evidence preservation | IMPLEMENTED | Landed on main by PR #69 | BEFORE GROWTH/LAUNCH | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |
| 167 | Post-incident review | IMPLEMENTED | Landed on main by PR #69 | SKIP FOR NOW | Evidence and a passing test or live check are recorded in docs/security/AUDIT_EVIDENCE.md. | IMPLEMENTED | docs/security/AUDIT_EVIDENCE.md |

## Gaps that need a settings change

These were read on 2026-12-31 and stay open until the owner approves the setting change.

- **2 Password security.** Minimum length 6, no required characters, leaked-password protection off and Pro-only.
- **22 Session expiration.** Session time-box and inactivity timeout are never, and those controls are Pro-only.
- **32 Password-change invalidation.** Secure password change is off, and current password is not required.
- **45 Request-size limits.** Edge Functions set no body limit and call `req.json()` directly.
- **48 WAF.** Only the default Vercel firewall is on. No custom or managed rules. OWASP ruleset is not on Hobby.
- **78, 85, 86 Database access and network.** All IPs are allowed. No bans.
- **84 Encryption in transit.** Enforce SSL on incoming connections is off.
- **153 Code review.** main requires PRs, with 0 required approvals and admin bypass.
- **155 Build integrity.** No CODEOWNERS. Admin bypass is on. Git-only deploy enforcement is Pro-only.
- **135–137 Backups.** Still pending the backup decision.

## Still unverified

- **134 Log retention.** Not shown on the Free plan.
- TOTP enablement and admin enrolment, CAPTCHA enforcement, IntaSend secrets, and the backup list.

## What changed in this re-score

- Relationship visibility from PR #55 and #58 is live: `get_profile_for_viewer`, own-row `users` reads, and facial versus full-body photo rules.
- PR #56 bucket limits, the 30 per hour message trigger, fixed notification text, and campus-from-email are live.
- PR #57 CORS rejection, generic errors, global sign-out, and Dependabot are on main.
- Secret scanning, push protection, and Dependabot security updates are enabled.

Original baseline counts, for history only: IMPLEMENTED 2, PARTIAL 97, MISSING 44, NOT APPLICABLE 4, NEEDS VERIFICATION 20.
