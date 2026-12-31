# Audit evidence for PARTIAL controls

Date: 2026-12-31. Production project `mhdjnhiqahsllbczbzpk`. Queries were read-only. No secrets are recorded here.

A control is marked IMPLEMENTED only when this file has evidence and a passing test or live check. Dashboard-only settings stay open. These statuses describe the open PRs. They are not merged.

## Live checks

| Control | Evidence | Status |
| --- | --- | --- |
| 11 | `admin_users` has 1 row, role `super_admin`. RBAC tests: `npm run test:admin-phase1`. | IMPLEMENTED |
| 12 | `admin_has_permission`, `admin_sanction_user`, and `admin_user_detail` are executable by `authenticated`, not `anon`. Phase 1 tests refuse admin RPCs without aal2 and refuse support campus writes. Phase 2 tests refuse sanction by support and by a normal user. | IMPLEMENTED |
| 15 | Messages SELECT policies `Allow users to read their own messages_v2` and `Users can read own messages` both use `(auth.uid() = sender_id) OR (auth.uid() = recipient_id)`. INSERT policy `messages_insert_own_sender` requires the sender, a bot message, pairing, and no block. `scripts/test-rls-audit-ci.mjs` checks participant and outsider reads. | IMPLEMENTED |
| 18 | `authenticated` has no SELECT on `users.phone`, `users.email`, or `users.whatsapp_number`. `campus_id` SELECT and UPDATE remain granted; trigger `trg_campus_server_side` is live, and `trg_set_campus_on_verification` is live. `campus_id_for_verified_email` is not executable by `anon` or `authenticated`. | IMPLEMENTED |
| 20 | `admin_sanction_user` exists and is not executable by `anon`. Phase 2 tests cover restriction, suspension, reactivation, and refused sanctions. | IMPLEMENTED |
| 51/52/62 | Storage policies limit `user-photos` insert, update, and delete to the caller's folder. Read uses `can_read_profile_photo_object(name)`. The RLS CI test refuses a cross-user delete, allows an owner delete, and refuses a signed-out read. | IMPLEMENTED |
| 59 | `user-photos` and `profile_photos` both have `public = false`. | IMPLEMENTED |
| 69 | No `anon` or `authenticated` SELECT grant on `users.phone` or `users.email`. | IMPLEMENTED |
| 72 | Live functions match the repo statements in `supabase/sql/production/20261116000000_production_account_deletion.sql`: request pauses the profile and clears OneSignal ids; finalize redacts phones to `+000000000`, marks sent messages `[deleted]`, and sets `db_finalized`; failure recording truncates `last_error` to 500 characters. `finalize_account_deletion` is service-role only. Deletion UI tests cover the client path. | IMPLEMENTED |
| 75 | `admin_user_detail` is executable by `authenticated`, not `anon`. Phase 1 and visibility tests cover permission and audit. | IMPLEMENTED |
| 79 | Browser client uses the anon key in `src/supabaseClient.js`. Unlock and deletion finalizers are service-role only. | IMPLEMENTED |
| 80 | All 56 `public` tables have `relrowsecurity = true`. | IMPLEMENTED |
| 102/103 | Unique indexes exist for `payment_intents.checkout_request_id`, `payment_intents.mpesa_transaction_id`, unresolved `purchase_key`, `payments.intasend_invoice_id`, and `intasend_webhook_events.invoice_id`. WP2 tests cover repeat callbacks. | IMPLEMENTED |
| 104/107 | `complete_connect_unlock` and `complete_force_connect` are service-role only. `gift_transactions` grants to `anon` and `authenticated` are SELECT only. The only policy is `Users can read own gift transactions`. Phase 0 test refuses a client gift insert. | IMPLEMENTED |
| 38 | Live `admin_dashboard_metrics` has no `EXECUTE` or `format(`. Live `rls_auto_enable` runs `EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity)` where `object_identity` comes from `pg_event_trigger_ddl_commands()`, not from a client. Client table and RPC names are literals. | IMPLEMENTED |
| 4 | Reset redirect in code is `${window.location.origin}/reset-password`, and OTP-15 checks that redirect. Token lifetime and the Auth redirect allow-list are dashboard settings. | NEEDS DASHBOARD READ |
| 21 | JWT expiry and session timeouts are Auth dashboard settings. | NEEDS DASHBOARD READ |
| 46 | Chat reads use `.limit(200)`, message lists use `.limit(100)`, and admin lists pass `p_limit` of 25. PostgREST max-rows is not visible in SQL. | NEEDS DASHBOARD READ |
| 88 | This environment cannot read Vercel environment metadata. | NEEDS DASHBOARD READ |
| 1 | Email confirmation and provider settings are Auth dashboard settings. The OTP tests cover the app flow. | NEEDS DASHBOARD READ |
| 3 | AuthGuard blocks an unconfirmed email, and OTP-12 covers that path. The production Confirm email flag is a dashboard setting. | NEEDS DASHBOARD READ |

## Tests added or reused

- `scripts/test-audit-partial-controls.mjs` checks source and CI wiring.
- `scripts/test-audit-partial-behavior.mjs` checks signed photo URLs and Sentry redaction.
- `scripts/test-otp-flow.mjs` covers generic login, signup, and reset errors, signed-out verification, and Home and Settings logout.
- `scripts/test-rls-audit-ci.mjs` checks message, profile, and storage isolation.
- `scripts/test-exif-strip.mjs` proves EXIF removal, JPEG output, the 1200px limit, and corrupt-image rejection. Both upload pages call `resizeImage`.
- `scripts/test-wp2-payment-initiation.mjs` refuses a missing session, ignores a client price, and refuses an unpaired Connect purchase.
- `scripts/test-admin-phase1-rbac.mjs` refuses audit-log updates.
- `scripts/test-admin-phase2-moderation.mjs` refuses sanctions from support and from a normal user.

## Still open

- 1, 3, 4, 21, 46, and 88 need a dashboard or owner-side read.
- 7: client screens and mocked tests use generic errors. Live GoTrue wording was not observed.
- 31: the payment function test returns 401 without a session. Notification and deletion functions call `auth.getUser`, but those two handlers were not executed with a missing, invalid, and valid token.
- 60: the signed-URL helper is tested with a mock. A live storage denial was not repeated in this pass.
- 65: onboarding writes are source-checked. The ProfileSetup submit path was not executed.
- 154: CI permissions are read-only. Branch protection and production deploy protection are owner settings.

## Per-control status for the 60

| Control | Status | PR |
| --- | --- | --- |
| 1 | NEEDS DASHBOARD READ | #68 |
| 3 | NEEDS DASHBOARD READ | #68 |
| 4 | NEEDS DASHBOARD READ | #68 |
| 7 | PARTIAL: live GoTrue wording unverified | #68 |
| 11 | IMPLEMENTED | #68 |
| 12 | IMPLEMENTED | #68 |
| 14 | IMPLEMENTED | #68 |
| 15 | IMPLEMENTED | #68 |
| 18 | IMPLEMENTED | #68 |
| 20 | IMPLEMENTED | #68 |
| 21 | NEEDS DASHBOARD READ | #68 |
| 24 | IMPLEMENTED | #68 |
| 31 | PARTIAL: notification and deletion token paths not executed | #68 |
| 38 | IMPLEMENTED | #68 |
| 46 | NEEDS DASHBOARD READ | #68 |
| 47 | IMPLEMENTED | #68 |
| 51 | IMPLEMENTED | #68 |
| 52 | IMPLEMENTED | #68 |
| 58 | IMPLEMENTED | #67 and #68 |
| 59 | IMPLEMENTED | #68 |
| 60 | PARTIAL: live signed-URL denial not repeated | #68 |
| 62 | IMPLEMENTED | #68 |
| 63 | IMPLEMENTED | #67 and #68 |
| 65 | PARTIAL: onboarding field list is source-checked; the submit path was not executed | #68 |
| 66 | IMPLEMENTED | #68 |
| 69 | IMPLEMENTED | #68 |
| 72 | IMPLEMENTED | #68 |
| 75 | IMPLEMENTED | #68 |
| 77 | IMPLEMENTED | #68 |
| 79 | IMPLEMENTED | #68 |
| 80 | IMPLEMENTED | #68 |
| 81 | IMPLEMENTED | #68 |
| 82 | IMPLEMENTED | #68 |
| 88 | NEEDS DASHBOARD READ | #68 |
| 97 | IMPLEMENTED | #68 |
| 102 | IMPLEMENTED | #68 |
| 103 | IMPLEMENTED | #68 |
| 104 | IMPLEMENTED | #68 |
| 105 | IMPLEMENTED | #68 |
| 107 | IMPLEMENTED | #68 |
| 108 | IMPLEMENTED | #68 |
| 109 | IMPLEMENTED | #68 |
| 112 | IMPLEMENTED | #68 |
| 113 | IMPLEMENTED | #68 |
| 115 | IMPLEMENTED | #68 |
| 117 | IMPLEMENTED | #68 |
| 119 | IMPLEMENTED | #68 |
| 120 | IMPLEMENTED | #68 |
| 124 | IMPLEMENTED | #68 |
| 127 | IMPLEMENTED | #68 |
| 132 | IMPLEMENTED | #68 |
| 150 | IMPLEMENTED | #68 |
| 154 | PARTIAL: branch protection and deploy protection unverified | #68 |
| 158 | IMPLEMENTED | #69 |
| 159 | IMPLEMENTED | #69 |
| 160 | IMPLEMENTED | #69 |
| 163 | IMPLEMENTED | #69 |
| 164 | IMPLEMENTED | #69 |
| 166 | IMPLEMENTED | #69 |
| 167 | IMPLEMENTED | #69 |
