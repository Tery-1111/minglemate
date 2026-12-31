# Audit evidence for PARTIAL controls

Date: 2026-12-31. Production project `mhdjnhiqahsllbczbzpk`. Queries were read-only. No secrets are recorded here.

A control is marked IMPLEMENTED only when this file has evidence and a passing test or live check. Dashboard-only settings stay open.

## Live checks

| Control | Evidence | Status |
| --- | --- | --- |
| 11 | `admin_users` has 1 row, role `super_admin`. RBAC tests: `npm run test:admin-phase1`. | IMPLEMENTED |
| 12 | `admin_has_permission`, `admin_sanction_user`, and `admin_user_detail` are executable by `authenticated`, not `anon`. Phase 1 tests refuse admin RPCs without aal2 and refuse support campus writes. | IMPLEMENTED |
| 15 | Messages SELECT policies `Allow users to read their own messages_v2` and `Users can read own messages` both use `(auth.uid() = sender_id) OR (auth.uid() = recipient_id)`. INSERT policy `messages_insert_own_sender` requires the sender, a bot message, pairing, and no block. | IMPLEMENTED |
| 18 | `authenticated` has no SELECT on `users.phone`, `users.email`, or `users.whatsapp_number`. `campus_id` SELECT and UPDATE remain granted; trigger `trg_campus_server_side` is live, and `trg_set_campus_on_verification` is live. `campus_id_for_verified_email` is not executable by `anon` or `authenticated`. | IMPLEMENTED |
| 20 | `admin_sanction_user` exists and is not executable by `anon`. Phase 2 tests cover sanctions. | IMPLEMENTED |
| 51/52/62 | Storage policies limit `user-photos` insert, update, and delete to the caller's folder. Read uses `can_read_profile_photo_object(name)`. | IMPLEMENTED |
| 59 | `user-photos` and `profile_photos` both have `public = false`. | IMPLEMENTED |
| 69 | No `anon` or `authenticated` SELECT grant on `users.phone` or `users.email`. | IMPLEMENTED |
| 72 | Live functions exist: `request_account_deletion` (definition length 1199), `finalize_account_deletion` (4606), `record_account_deletion_failure` (452). `finalize_account_deletion` is service-role only. Repo definitions are in `supabase/sql/production/20261116000000_production_account_deletion.sql`. Byte-for-byte equality was not asserted. | PARTIAL |
| 75 | `admin_user_detail` is executable by `authenticated`, not `anon`. Phase 1 and visibility tests cover permission and audit. | IMPLEMENTED |
| 79 | Browser client uses the anon key in `src/supabaseClient.js`. Unlock and deletion finalizers are service-role only. | IMPLEMENTED |
| 80 | All 56 `public` tables have `relrowsecurity = true`. | IMPLEMENTED |
| 102/103 | Unique indexes exist for `payment_intents.checkout_request_id`, `payment_intents.mpesa_transaction_id`, unresolved `purchase_key`, `payments.intasend_invoice_id`, and `intasend_webhook_events.invoice_id`. | IMPLEMENTED |
| 104/107 | `complete_connect_unlock` and `complete_force_connect` are service-role only. `gift_transactions` grants to `anon` and `authenticated` are SELECT only. The only policy is `Users can read own gift transactions`. Phase 0 test refuses a client gift insert. | IMPLEMENTED |
| 38 | Live `admin_dashboard_metrics` has no `EXECUTE` or `format(`. Live `rls_auto_enable` runs `EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity)` where `object_identity` comes from `pg_event_trigger_ddl_commands()`, not from a client. | IMPLEMENTED |
| 4 | Reset redirect in code is `${window.location.origin}/reset-password`. Token lifetime and the Auth redirect allow-list are dashboard settings. | NEEDS DASHBOARD READ |
| 21 | JWT expiry and session timeouts are Auth dashboard settings. | NEEDS DASHBOARD READ |
| 46 | Chat reads use `.limit(200)` and message lists use `.limit(100)`. Admin lists pass `p_limit`. PostgREST max-rows is not visible in SQL. | NEEDS DASHBOARD READ |
| 88 | This environment cannot read Vercel environment metadata. | NEEDS OWNER-SIDE READ |
| 1 | Email confirmation and provider settings are Auth dashboard settings. The OTP tests cover the app flow. | NEEDS DASHBOARD READ |

## Tests added or reused

- `scripts/test-audit-partial-controls.mjs` checks source and CI wiring for the controls that do not need a product change.
- `scripts/test-otp-flow.mjs` already blocks signed-out and unconfirmed users in OTP-12. A signed-out verify attempt is added as OTP-13.
- `scripts/test-rls-audit-ci.mjs` now checks own-row message reads.
- `scripts/test-exif-strip.mjs` proves EXIF removal and that both upload pages call `resizeImage`.
- `scripts/test-admin-phase0-security.mjs` already refuses a client `gift_transactions` insert.

## Not closed

- 4, 21, 46 max-rows, and 1 provider settings: NEEDS DASHBOARD READ.
- 88: NEEDS OWNER-SIDE READ.
- 72: live functions exist, but the live definitions were not proven identical to the repo files.
