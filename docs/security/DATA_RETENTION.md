# Data retention

**Status:** owner-approved documentation (audit item M8).  
**Rule:** current behaviour is taken from repository code and production SQL. Live production application of a file is stated only when a file or verification doc records it. Proposed periods are **NEEDS OWNER CONFIRMATION**.  
**Legal frame:** Kenya Data Protection Act, 2019. Storage limitation is a DPA principle; exact statutory periods for tax records are **NEEDS OWNER CONFIRMATION** with counsel. This file is not legal advice.

The Privacy Policy (`src/pages/Privacy.jsx` §8) currently uses qualitative language (“until you delete your account”, “a reasonable period”, “period required by Kenyan tax and commercial law”, “providers’ standard retention windows”). It does not name day counts.

Account deletion is implemented in `supabase/sql/production/20261116000000_production_account_deletion.sql` and `supabase/functions/request-account-deletion/`. The production SQL header says the owner applies it in a controlled release. `docs/ACCOUNT_DELETION_OUTSTANDING_VERIFICATION.md` treated backup readiness as a release hold. Whether that SQL and function are live on production is **NEEDS VERIFICATION**.

No scheduled retention job exists in the repository. Data stays until a user action, account deletion, or a manual owner action.

---

## 1. Profiles

**Current behaviour (code):**

- Profile rows live in `public.users` for the life of the account.  
- Users can edit allowed columns from the app.  
- Pause sets `profile_status = 'paused'` (`src/pages/Settings.jsx`); it does not delete the row.  
- On deletion request, phase 1 pauses the profile, clears `onesignal_player_id`, and disables notifications (`request_account_deletion`).  
- Phase 2 deletes `public.users` (and `public.profiles` if present) after related rows are deleted or detached (`finalize_account_deletion`).  
- Privacy Policy: account and profile data kept until the user deletes the account.

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- Active account: keep while the account exists.  
- After deletion: no profile row.  
- Paused accounts: keep until the user resumes or deletes.  
- Incomplete onboarding rows: owner to choose a cleanup period (none exists today).

---

## 2. Photos

**Current behaviour (code):**

- Metadata in `public.photos` (and `public.user_photos` if present). Files in Storage bucket `user-photos` under `{userId}/…`.  
- Replacing a photo in `src/pages/Photos.jsx` uploads a new object, then best-effort deletes the previous object. Failure leaves the old file.  
- `src/pages/PhotoUpload.jsx` upserts `{userId}/{slot}.jpg` and does not delete other leftover keys.  
- Account deletion calls Storage API cleanup for every object under the user prefix (`storage-cleanup.ts`), then deletes photo metadata rows.  
- Signed display URLs last 3600 seconds (`src/lib/photoUrls.js`). That is link lifetime, not file retention.

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- Keep current photos while the account exists.  
- Delete files and metadata on account deletion (already the coded path).  
- Optional: periodic cleanup of orphaned Storage objects after failed replacements.

---

## 3. Messages

**Current behaviour (code):**

- Chat inserts are bot-only (`is_bot = true`) in production SQL `20261230120000_production_admin_matches_messages_progress.sql`. Typed chat is off in `src/pages/Chat.jsx` (`TYPED_CHAT_ENABLED = false`).  
- While both accounts exist, messages stay in `public.messages`. Chat reads up to 200 rows; the Messages list reads up to 100. Those are query limits, not deletion.  
- No TTL or archive job is in the repository.  
- On account deletion: sent messages are anonymised (`content = '[deleted]'`, `sender_id = null`); messages **received** by the deleted user are deleted (`finalize_account_deletion`).

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- Keep conversation rows while both participants’ accounts exist, unless a shorter product period is chosen.  
- Keep the deletion anonymise/delete split.  
- Owner to decide whether anonymised `[deleted]` rows should later be hard-deleted.

---

## 4. Section 1 and Section 2 answers

**Current behaviour (code):**

- Section 1 answers live in `public.user_responses` (and legacy `section1_responses` if present).  
- Section 2 answers live in `public.section2_responses`. Progress lives in `public.section2_chat_progress`.  
- No retention job deletes answers while the account exists.  
- Account deletion deletes `user_responses`, `section1_responses`, `section2_responses`, and `section2_chat_progress` for that user.  
- Production Section 1 cutover SQL (`20261022180000_production_section1_responses.sql`) can delete legacy answer rows during migration; that is a one-time cutover, not ongoing retention. The file header says **NOT APPLIED**.

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- Keep answers while the account exists (needed for matching).  
- Delete on account deletion (already the coded path).  
- Owner to decide whether unmatched historical answers need a shorter period.

---

## 5. Reports

**Current behaviour (code):**

- Users insert into `public.reports` (`reason` free text).  
- No status lifecycle or retention job is required by the current admin list beyond reading rows.  
- Account deletion **retains** report rows and sets `reporter_id` / `reported_id` to null (`finalize_account_deletion`).  
- Privacy Policy: reports and moderation records kept for “a reasonable period”.

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- Suggested starting point: 24 months after the report, then delete or further anonymise.  
- Keep detached report rows after account deletion until that period ends.

---

## 6. Audit logs

**Current behaviour (code):**

- `public.admin_audit_log` stores admin id, target user id, category, details, timestamp (`20261231120000_production_admin_backend.sql`). RLS on, no client grants.  
- `admin_id` references `admin_users(user_id) ON DELETE CASCADE`. Removing an admin membership deletes that admin’s audit rows.  
- Account deletion SQL does **not** mention `admin_audit_log`. `target_user_id` has no FK, so a deleted user’s id can remain in old audit rows.  
- `account_deletion_requests` is service-role only. Its PK references `auth.users(id) ON DELETE CASCADE`, so the request row is removed when the auth user is deleted.  
- No retention job deletes audit rows by age.  
- Supabase / Vercel / Sentry / PostHog log retention is a provider setting. The repository does not record the live values (**NEEDS VERIFICATION**).

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- Admin audit log: 24 months, and **do not** cascade-delete audit rows when an admin membership is removed (that would need a later schema change).  
- Platform logs: use the provider default until the owner records the actual window.  
- Deletion-request rows: they currently disappear with the auth user; owner to decide whether a detached deletion receipt should be kept.

---

## 7. Payment records

**Current behaviour (code):**

- `payment_intents` hold amount, phone, status, callback key, provider ids. Clients have no table grant (`20261022150000_production_baseline_objects.sql`).  
- `payment_receipts` (WP2 SQL) stores receipt number and provider meta; FK to `payment_intents` is `ON DELETE CASCADE`. WP2 production file header says **NOT APPLIED** by that work package.  
- Legacy `payments`, `token_purchases`, and `gift_transactions` exist in deletion SQL.  
- Account deletion **retains** payment evidence: detaches `user_id` / `recipient_user_id`, redacts phones to `+000000000`, clears callback keys. `connect_unlocks` snapshots are retained with both party ids nulled. `payment_prompts` are deleted.  
- Pending intents are expired and lose their callback key when deletion is requested.  
- Settings and Privacy Policy tell the user that payment and contact-unlock records may be kept for legal and dispute purposes.  
- No job deletes old payment rows after a fixed period.  
- Manual reconciliation is an owner SQL procedure (`docs/MANUAL-PAYMENT-RECONCILIATION.md`).

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- Keep payment intents, receipts, and detached unlock snapshots for the period Kenyan tax and commercial law requires. Counsel should name the year count.  
- After that period, delete or further redact remaining phone/provider fields.  
- Do not cascade-delete receipts if intents are ever purged; that FK behaviour needs an owner decision before any purge job.

---

## 8. Analytics and error data

**Current behaviour (code):**

- PostHog starts only if `VITE_POSTHOG_KEY` is set. Autocapture off, pageview capture off, session recording off, `person_profiles: "identified_only"`. `identifyUser` sends the user id only (`src/lib/analytics.js`). Logout calls `posthog.reset()`.  
- Sentry starts only if `VITE_SENTRY_DSN` is set. `sendDefaultPii: false`. `beforeSend` keeps only user id and drops cookies and headers (`src/lib/sentry.js`).  
- The app does not set a retention period. Privacy Policy: “providers’ standard retention windows”.  
- Live PostHog and Sentry project retention is **NEEDS VERIFICATION**.

**Proposed retention — NEEDS OWNER CONFIRMATION:**

- PostHog: 12 months, or the shortest window the plan allows.  
- Sentry: 90 days for events, unless a longer window is needed for an open incident.  
- On account deletion, delete or anonymise the PostHog person if the project supports it. The app does not do this today.

---

## 9. Other categories (for completeness)

| Category | Current behaviour (code) | Proposed — NEEDS OWNER CONFIRMATION |
|---|---|---|
| Notifications | Deleted on account deletion | Delete after 90 days even if the account remains |
| Blocks | Deleted on account deletion | Keep while the account exists |
| Match history | Deleted for the leaving user; other users’ slots nulled | Keep while the account exists |
| Backups | Weekly dump workflow disabled; artifacts would last 7 days if enabled | Provider backup retention **NEEDS VERIFICATION**; dumps contain personal data |
| Contact fields on `users` | Kept while the account exists; withheld from other users by grants | Delete with the profile |

---

## 10. What is not implemented

- No cron or Edge Function deletes data by age.  
- No documented RPO/RTO.  
- Privacy Policy periods are qualitative.  
- Proposed periods in this file are not product decisions until the owner confirms them.

After confirmation, update `src/pages/Privacy.jsx` §8 to the agreed periods. That UI change is out of scope for this docs PR.
