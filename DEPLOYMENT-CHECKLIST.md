# Security Remediation — Deployment Checklist

> **⚠️ Reconciliation 2026-10-14 — read this before deploying.** 7 claims below
> are false (3.3's header name, 5.1's bucket, 6.1's route, 6.2's login flow, 6.4's
> admin flow, the "eleven steps" count, the extra `SERVICE_ROLE_KEY`) and two
> conflicts must be resolved first (the project ref, the test-user email). All 33
> unchecked items are still unverified; five cannot pass as written. See
> [docs/docs-reconciliation-2026-10-14.md](docs/docs-reconciliation-2026-10-14.md) §3.

Work through these **in order**. Code changes are already in the repo; these steps activate them. There is one schema entrypoint (step 1.1) plus two smaller migrations that must be applied after it (1.1b, 1.1c); all three are idempotent, so re-running any of them is safe.

---

## 1. SQL migrations (Supabase Dashboard → SQL Editor)

Run these in order, after the chain in each case:

- [ ] **1.1** `supabase/migrations/20261014150000_consolidated_schema_chain.sql`
      — the whole schema, in dependency order, in one idempotent script. Paste it
      into the SQL editor and run it (or `supabase db push`; the filename's
      timestamp sorts after everything it replaces).

      It replaces the eleven hand-ordered steps this checklist used to list: the
      profile/RLS fixes, the answers-column fix, the dead bot trigger, the
      payment-intents and messages/section2 foundations, the account-settings
      surface (blocks, deletion), the product flow (matches, conversations,
      connect_unlocks, reports, the paid-contact RPCs), the storage policies,
      the admin backend, the matches-shape reconciliation, the payment-intent
      lifecycle, and the share-toggles / entitlement-clamp migrations.

      Every object those files declared two or three times
      (`payment_intents.callback_key`, `processed_payment_callbacks`,
      `enforce_message_rate_limit`, the messages and matches policies,
      `profiles_public`, `my_profile()`, `complete_connect_unlock`,
      `get_unlocked_contacts`, `handle_new_user`, the `matches` table and its
      index, the Section 2 entitlement columns) is now defined exactly once, by
      the stage that owns it, keeping the version that was live after the old
      order had run. Three hazards the old order survived only by luck are
      fixed: `public.user_blocks` and `public.reports` now exist before the
      messages policies and `admin_reports_list()` that read them, and the
      Section 2 entitlement columns exist before the view that lists them.

      The retired files are retained under `supabase/sql/superseded/` as
      reference rather than verbatim copies: two of them (`fix_rls.sql`,
      `product_flow_bundle.sql`) carry a clarifying edit noted inline, so that a
      re-run cannot undo a fix the chain makes. **Do not run them.** Running one after the chain can
      re-open a defect the chain closes: `harden_resilience.sql`, for example,
      re-creates `enforce_message_rate_limit` counting by `messages.created_at`
      — a column that does not exist — so every message insert fails with 42703,
      and the account-settings/profile copies would re-collide on
      `profiles_public`, whose column list Postgres will not change.

      Preconditions (a normal Supabase project already has them; the chain adds
      only the columns its own scripts introduced): `auth.users`, `auth.uid()`,
      `pgcrypto`, `public.users`, `user_responses`, `messages` (with `sent_at`),
      `section2_chat_progress`, `campuses`, `notifications`, `photos`,
      `token_purchases`, `match_history` (the legacy weekly-engine table — three
      functions read it and no file in this repository creates it), and the
      `storage` schema.

      It also carries the **entitlement evidence** stage, which needs no setup of
      its own. Every server-side grant in the schema — the 14-day trial, the paid
      Section 2 unlock, the paid contact snapshot, the paid Qrashe pair, the free
      14-question contact reveal, profile pause/resume/deletion, the admin role,
      campus flags and the maintenance banner — is written to
      `public.entitlement_grants`: one append-only row per change, with the
      previous value, the new value, who did it, which role, how, and why — the
      reason either stated by the grant path or found by the database as the
      evidence (a succeeded intent). Grant paths that say nothing are still
      recorded (`reason_source = 'none'`), because the point is that no path can
      change an entitlement unrecorded, not that every path is polite.

      The ledger has no cascade delete on purpose: a record that vanished with
      its row could not describe the deletion it was meant to prove. The truth is
      re-derived rather than trusted — `public.entitlement_evidence_anomalies`
      asks whether a paid unlock has a succeeded intent behind it, whether a
      non-standard trial expiry has a grant that states a reason, whether the
      reveal disagrees with the question count, and whether anyone holds the
      admin role with no record of how. `inspect_state.sql` reports those
      findings in section **10 ENTITLEMENTS**, next to the coverage and the
      unexplained grants; `public.payment_review_queue` lists every payment that
      needs a human (see step 1.2).

- [ ] **1.1b** `supabase/migrations/20261015120000_rls_closure_precondition_tables.sql`
      — apply this **as well** (same paste, or `supabase db push`). It is a
      separate version on purpose: `supabase db push` never re-runs a migration
      version it has already recorded in `supabase_migrations.schema_migrations`,
      so folding this fix into the chain above would be a silent no-op on any
      project that has already applied it — and a security change a routine push
      skips is not a change. It brings the four precondition tables the chain
      reads but never locks (`photos`, `notifications`, `token_purchases`,
      `campuses`) under RLS, retires the legacy `"System can insert
      notifications"` policy that let any client forge a match alert, keeps
      photo writes owner-scoped, and leaves `token_purchases` server-only.
      Idempotent and safe to re-run; a project missing one of the four tables
      still applies the rest.

      It deliberately does **not** drop the legacy `"Public can read campuses"`
      read policy — whether an anonymous client should still read the campus
      directory is an open product decision (audit 2026-10-15, proposal §7.2) —
      and it leaves `users.campus_id` alone, for the same reason. Verify with
      `node scripts/check-schema-chain.mjs`, which now asserts the closure and
      fails if the file is missing.

- [ ] **1.1c** `supabase/migrations/20261015160000_photos_unique_per_user_and_type.sql`
      — apply this **as well, after 1.1b** (the closure is `20261015120000`, this
      is `20261015160000`). Separate version for the same reason: `supabase db
      push` never re-runs a version it has already recorded, so folding this into
      the chain would be a silent no-op on every project that has applied it.

      It adds the one thing the photo upload path was missing: a unique
      constraint on `public.photos (user_id, photo_type)`. Both writers upsert
      against that pair (`src/pages/Photos.jsx`, `src/pages/PhotoUpload.jsx`) and
      PostgREST can only build `on conflict (user_id, photo_type)` from a unique
      constraint or unique index on it, so every upload failed with `42P10` —
      before RLS was consulted, which is why it also failed for the service role.
      The rule is the existing product one (exactly two slots, a facial photo and
      a full-body photo), so this states behaviour the app already assumed rather
      than introducing any.

      **It refuses to touch your data.** If the project already holds more than
      one row for the same `(user_id, photo_type)`, the migration stops and names
      the offending pairs; nothing is deleted or merged, because deciding which of
      two photos of the same person survives is a product decision. Resolve those
      rows by hand and re-apply. On a project with no duplicates it is a plain
      schema change, and running it again is a no-op.

      Verify with `node scripts/check-schema-chain.mjs`, which now asserts this
      migration too: that the constraint is on those two columns, that the
      duplicate check runs before it, that duplicates stop the file with the pairs
      named, and that the file contains no `delete`/`update`/`insert` and no
      policy, grant or revoke. Step 1.4 reports its state in section **07
      SCRIPTS** of `inspect_state.sql`, read from the constraint in the catalog —
      not from the file's presence.

- [ ] **1.1d** `supabase/migrations/20261206120000_payment_reliability_state.sql`
      — apply **after 1.1c**. Its production change record is
      `supabase/sql/production/20261206120000_production_payment_reliability_state.sql`
      and it is the same file's statements plus a post-check, so apply either
      one (the production record asserts its own result and rolls back if
      anything is missing).

      It is the payment-reliability state model: `payment_intents.status` gains
      `submitted`, `submission_state` distinguishes never-submitted /
      acknowledged / rejected / ambiguous, `purchase_key` (a stored generated
      column) plus the partial unique index
      `payment_intents_unresolved_purchase_uidx` make **one unresolved payment
      per purchase** a database invariant rather than an application pre-check,
      and the settlement columns record what each payment actually bought
      (`entitlement_existed_before`, `entitlement_state`,
      `refund_review_required` / `_reason` / `_flagged_at`, `paid_at`,
      `settled_at`, `unresolved_released_at`). It adds
      `public.release_unresolved_payment_intent()` — the only evidence-backed
      way out of the unresolved set — and the read-only operator view
      `public.payment_review_queue`.

      **Additive only.** No table or column is dropped, no row is deleted, no
      entitlement rule is redefined, and the single index refuses to be created
      over pre-existing duplicate unresolved purchases (it names them and stops
      rather than deleting anything).

      **It needs no alerting.** This step does not create or call
      `ops_alerts`, `raise_payment_anomaly_alerts()`, `dispatch_ops_alerts()`,
      `payment_ops_tick()`, `expire_stale_payment_intents()` or
      `payment_intent_anomalies` — those do not exist on the production project
      and alert dispatch is out of scope for this change. Exceptions are
      recorded in the columns above and listed by `payment_review_queue`.

      Verify with `node scripts/verify-wp2-payment-schema.mjs` (static) and
      `node scripts/test-wp2-payment-initiation.mjs` /
      `node scripts/test-wp2-payment-callback.mjs` (the real SQL and the real
      Edge Function code against an in-memory Postgres).

- [ ] **1.1e** `supabase/migrations/20261206130000_payment_status_rpc.sql`
      — apply **after 1.1d** (it reads `purchase_key`).

      It adds `public.my_payment_status(p_purpose, p_recipient_user_id)`, the
      buyer-only interface the Payment screen now uses instead of inferring
      "paid" from the entitlement tables. Identity is `auth.uid()` and it
      filters on it internally, so the purchase argument cannot be used to read
      another buyer's row; it publishes no callback key, no phone, no provider
      credential and no recipient identity. Executable by `authenticated` and
      `service_role` only, `SECURITY DEFINER` with a pinned `search_path`.

      Without it the Payment screen cannot distinguish awaiting / unresolved /
      succeeded / failed, so apply it with 1.1d rather than later.

- [ ] **1.2** **Give the unresolved payments an owner — the manual reconciliation
      procedure.** There is no scheduled job and no alert channel for this, and
      this change does not add one: `payment_ops_tick()`,
      `expire_stale_payment_intents()`, `raise_payment_anomaly_alerts()`,
      `dispatch_ops_alerts()`, `ops_alerts` and `payment_intent_anomalies` are
      **not present** on the production project. A stuck payment is therefore
      found by looking, and cleared by a person who writes down why. The full
      procedure is in
      [`docs/MANUAL-PAYMENT-RECONCILIATION.md`](docs/MANUAL-PAYMENT-RECONCILIATION.md);
      the short version:

      a. **Find them.** Any row in `public.payment_review_queue` (a read-only
         view) is a payment a human has to look at: it carries the intent id,
         the purchase, `status`, `submission_state`, the verification result,
         `refund_review_required` / `_reason`, the receipt rows awaiting review,
         `attribution_error` and the last release attempt.

      b. **Look for money before you look for an error.** For an intent whose
         submission is unresolved (`submission_state = 'ambiguous'`, or a
         `checkout_request_id` that never produced a callback) the only question
         that matters is whether the customer was charged. Check, in this order:
         the M-Pesa statement for the paying number in the request window; the
         Daraja transaction-status answer already stored on the row
         (`verification_state`, `verification_result_code`,
         `verification_result_desc`, `verification_checked_at`); and any callback
         that arrived later (`settled_at`, `late_callback_at`,
         `mpesa_transaction_id`). A **late callback settles the intent by itself**
         — do not release a row a genuine callback is about to settle.

      c. **Only release what the evidence says was not collected.** A release is
         `select public.release_unresolved_payment_intent('<intent-uuid>',
         '<why>', '<the evidence you looked at>');` run by the project owner in
         the Supabase SQL editor, or by a caller holding the service role. The
         function is not executable by `anon` or `authenticated`, so there is no
         signed-in way to run it. Both strings are mandatory and are stored
         verbatim, and the evidence must begin with `Operator: <name>.` because
         the function records no person identity.

      d. **Inconclusive evidence means do nothing.** The purchase stays blocked
         (that is finding D2: a replacement purchase is refused while one is
         unresolved) until either the provider settles it or a person can show
         it was not collected. Leaving a row locked is a correctness choice, not
         an outage: `my_payment_status()` keeps telling the buyer it is being
         confirmed, and no second charge can be started.

      e. **What the release records.** It is a single locked transition out of
         the unresolved set: it refuses a `succeeded` payment outright, refuses
         an already-final row, and writes `status='failed'`, your reason as
         `status_reason`, the evidence as `unresolved_release_evidence`, plus
         `unresolved_released_by = null`, `unresolved_released_by_role =
         'service_context'`, `unresolved_release_previous_status`,
         `unresolved_released_at` and `settled_at`. That is the audit trail;
         there is no silent path, and there is no person identity because the
         database cannot establish one — which is why the evidence string must
         name the operator.

      **It does not refund anything, and it must not be used as one.** A second
      genuine collection is recorded (`payment_receipts`) and flagged
      (`refund_review_required`) for a human to refund through M-Pesa. No code in
      this package moves money back.

- [ ] **1.3** Insert yourself as admin (get your UUID from Dashboard → Authentication → Users):

      ```sql
      insert into public.admin_users (user_id) values ('YOUR-AUTH-USER-UUID');
      ```

- [ ] **1.4** `supabase/sql/inspect_state.sql` — **paste this after 1.1, and
      after every future re-run of it.** Read-only (a single `SELECT`, so it
      creates and changes nothing and is safe to re-run any number of times),
      and it answers from the live catalogs rather than from any file's comment:
        * the real columns of every table and view the app queries;
        * every policy, trigger and function, with execute grants, plus which
          required ones are simply absent;
        * whether the one entrypoint is APPLIED — one row for the whole chain,
          `<file>  [have/want objects]`, with a PARTIAL naming exactly which
          objects are missing, plus the retired files named once as retired;
        * whether a cron job runs the matcher — nothing in this repository
          schedules the matcher, so a scheduled run was created outside the
          repo — and whether the one schedule this repository does create
          (`payment-ops-tick`) exists, plus whether any alert it raised was
          actually delivered (including the entitlement findings it now
          raises);
        * section **10 ENTITLEMENTS**: how many of the seven grant paths carry
          the recorder (six plus a notice when `public.campuses` does not
          exist), how many grants the ledger holds and across how many kinds,
          how many grants have neither a reason nor evidence, and one row per
          live finding from the verdict.
      Filter to what needs work with
      `where status in ('MISSING','NOT APPLIED','PARTIAL','WARN','INDETERMINATE')`.
      `INDETERMINATE` is the migration-history row in 07 SCRIPTS saying it could not
      read `supabase_migrations.schema_migrations` — a project that has never been
      CLI-pushed. It is listed here because it is the one status that needs a
      human decision (apply with `db push`, or confirm the SQL ran another way).

**Verify:** after 1.1, `inspect_state.sql` (1.4) must show the chain row
`APPLIED` with `[n/n objects]` — anything less is a PARTIAL that names the
missing object. Then run `supabase/sql/audit_rls.sql`: `users` has policies
incl. `users_select_authenticated`, `user_responses` has owner-only policies,
`payment_intents` exists with zero policies, and triggers `on_auth_user_created`
and `trg_contacts_unlocked` exist. Spot checks that the chain's repairs landed:
`user_responses.responses_array` is `text[]` (it was `integer[]`, so every
answer click failed); `pg_constraint` for `public.matches` shows
`matches_status_check`, `matches_tier_check`, `matches_distinct_pair_check` and
`matches_unique_pair`, with only `matches_select_participant` (SELECT) in
`pg_policies`; `user_blocks` exists with its 3 policies;
`request_account_deletion` and `get_unlocked_contacts` appear in
`\df public.request*`; `payment_intents` carries the ticket/unlock evidence
columns (`ticket_state`, `unlock_state`, `verification_state`);
`select * from public.payment_intent_anomalies;`
expects no `paid_but_not_unlocked`; and
`select ticket_state, unlock_state from public.payment_intents order by created_at desc limit 5;`
reads back. `select * from public.entitlement_evidence_anomalies;` expects no
row (and `select count(*) from public.entitlement_grants;` counts the grants
the chain's own paths have made — a fresh database has none). Section **08
CRON** must show `payment-ops-tick schedule (expire + alert)` as `scheduled`
(not MISSING, and not WARN) and `ops alerts actually delivered` as `ok`; section
**10 ENTITLEMENTS** must show `recorder coverage (every grant path)` as `ok`
(`INFO` with a six-of-seven note is also correct on a project where
`public.campuses` does not exist — the chain reads that table but never creates
it). All of these are read-only rows, so this costs nothing to re-check.

---

## 2. Deploy edge functions (from `minglemate/`, requires `supabase login` + `supabase link --project-ref mhdjnhiqahsllbczbzpk`)

- [ ] **2.1** `npx supabase functions deploy initiate-payment` (purpose-based pricing: section2 200 / force_connect 80 / connect_tier1 70 / connect_tier2 50 — server-enforced)
- [ ] **2.2** `npx supabase functions deploy payment-callback --no-verify-jwt` (**required with 1.1**: the function now screens the ticket on the failure branch too, asks `payment_intent_expiry_state()` for the window verdict instead of reading `expires_at` itself, and records the verified unlock outcome) (dispatches by purpose: Qrashe creation + recipient push for force_connect; contact snapshot + conversation lock for connect_*)
  - payment-callback authenticates the Daraja callback itself with the per-intent key; the gateway JWT check must stay off for this function only.
- [ ] **2.3** `npx supabase functions deploy send-notification`
- [ ] **2.4** ~~`run-weekly-matching`~~ — **retired**: it read `section1_responses`, a table nothing writes, so it always produced zero matches; the live engine is `match-generator`. No cron or code calls it (verified repo-wide). **Undeploy:** `npx supabase functions delete run-weekly-matching`
- [ ] **2.5** `npx supabase functions deploy match-generator`

2.5 carries the pause/block enforcement from the account-settings foundation (it skips `profile_status <> 'active'` and blocked pairs). Redeploying it is **required with 1.1** — including if it was already deployed before. The matches-shape part of the chain is why: the weekly engine no longer writes `matches`, so an older deployment would keep inserting `pending` / `is_visible` rows into the Qrashe table.

**Secrets check** (`npx supabase secrets list`): must include `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE`, `MPESA_PASSKEY`, `MPESA_CALLBACK_URL`, `ONESIGNAL_API_KEY`, `ONESIGNAL_APP_ID`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (and `SERVICE_ROLE_KEY` for match-generator's cron path — set both spellings if needed).

`payment-callback` additionally corroborates each receipt through Daraja's transactionstatus query. That needs `MPESA_INITIATOR`, `MPESA_SECURITY_CREDENTIAL` (the RSA-encrypted initiator credential) and `SUPABASE_FUNCTION_URL` (the function's own public URL, used for both the result and queue-timeout URL). Without them the intent records `verification_state='unavailable'` naming what is missing — the unlock still happens, because the re-verify is corroboration and deliberately not a gate. `MPESA_ENV=production` switches the Daraja base URL; note `payment-callback` honours it but `initiate-payment` still posts to the sandbox host, so production currently needs that fix before real payments can work end to end.

**Verify:** `curl -X POST https://mhdjnhiqahsllbczbzpk.supabase.co/functions/v1/initiate-payment` with no auth → expect `401 Authentication required` (was: it accepted anything). Same for `match-generator` → `403 Forbidden`.

---

## 3. Frontend deploy (Vercel)

- [ ] **3.1** Merge/push this branch — Vercel auto-deploys with the new `vercel.json` headers
- [ ] **3.2** After deploy, load the site and open DevTools → Console: confirm **no CSP violations**. Known good paths: Supabase API (`*.supabase.co`), OneSignal CDN + worker, Google Fonts. If OneSignal service worker complains, add `https://minglemate-os.vercel.app` style origins per OneSignal's docs.
- [ ] **3.3** Confirm response headers in DevTools → Network → first doc request: `content-security-policy`, `x-frame-options: DENY`, `x-content-type-options: nosniff` present.

---

## 4. Rotations (burned secrets from git history)

- [ ] **4.1** Admin password `minglemate-admin-2025` — obsolete (no longer used in code); no action needed beyond history scrub decision.
- [ ] **4.2** `VITE_ADMIN_PASSWORD=TWO#0292024` — obsolete; was never read by current code.
- [ ] **4.3** The hardcoded **anon JWT** in old Admin.jsx — it's an *anon* key (public by design), but rotate anyway: Dashboard → Settings → API → **Rotate anon key**, then update `VITE_SUPABASE_ANON_KEY` in Vercel env vars.
- [ ] **4.4** If you want the history scrubbed so these strings stop being recoverable: `git filter-repo --path .env --invert-paths` + force-push (destructive — coordinate first; breaks clones).

---

## 5. Dashboard settings (no code)

- [ ] **5.1** Storage → `profile_photos` bucket → confirm the chain's `storage.objects` policies applied (public read; write/delete owner-scoped to `auth.uid()/*`).
- [ ] **5.2** Auth → Rate Limits: confirm sane OTP caps (default 30/hr/email ok to start).
- [ ] **5.3** Auth → URL Configuration: production redirect allow-list only.
- [ ] **5.4** OneSignal dashboard: confirm allowed origins = `https://minglemate.vercel.app` (localhost already there for dev).
- [ ] **5.5** Delete the abandoned test user `buffy.tester@student.university.ac.ke` (Authentication → Users).

---

## Admin panel prerequisites

The Admin Reports tab (`Admin.jsx:117`) will fail until the consolidated chain is
applied AND `admin_reports_list` exists with its `is_admin()` guard. Applying the
chain in staging and confirming the function returns without error is a hard
prerequisite — the guard lives in the database, not the frontend, so the Reports
tab stays broken until `supabase/migrations/20261014150000_consolidated_schema_chain.sql`
has been run against the project. A signed-in non-admin calling the RPC by hand
must get `42501 Forbidden`, not rows.

---

## 6. Post-deploy verification (order matters)

- [ ] **6.1** **Signup:** create a fresh account → should land on `/onboarding` with NO RLS error; profile row exists in `users`.
- [ ] **6.2** **Login:** request OTP → generic "If that email is registered…" message on bad email (no enumeration); real code arrives for real users.
- [ ] **6.3** **Section 1:** answer all 50 → check `user_responses.responses_array` contains **answer text**; `users.section1_complete = true`.
- [ ] **6.4** **Matching (admin):** as admin, open `/admin` → stats load via RPC → Trigger Matching → `match_history` rows created; non-admin account gets "no access" card.
- [ ] **6.5** **Payment:** initiate STK push → `payment_intents` row appears (pending) → pay with test PIN → intent flips `succeeded`, `users.section2_unlocked = true`, one `token_purchases` row. Try replaying the callback → no duplicate.
- [ ] **6.6** **Paywall:** non-paying user chats with match → contact card absent; try `supabase.rpc('get_match_contact', ...)` manually with a non-matched UUID → empty. After 14 questions → card appears with correct contact.
- [ ] **6.7** **Push:** trigger a notification → arrives on subscribed device; confirm a non-logged-in curl to `send-notification` returns 401.
- [ ] **6.8** **Photos:** try a 10 MB upload → blocked with message; rename a `.txt` to `.jpg` → blocked by magic-byte sniff.
- [ ] **6.9** **Headers:** external scan (securityheaders.com) → grade A or better.
- [ ] **6.10** **Account settings:** Settings page loads and pause toggle flips `users.profile_status`; a blocked user cannot insert a message (RLS rejects); delete-account flow anonymizes sent messages and removes the auth user.
- [ ] **6.11** **Reconciliation:** open `public.payment_review_queue` and read the
      rows. For one of them, follow
      [`docs/MANUAL-PAYMENT-RECONCILIATION.md`](docs/MANUAL-PAYMENT-RECONCILIATION.md)
      end to end on a test purchase: an ambiguous submission shows up there, a
      release without a reason or evidence is refused, a release attempted by a
      signed-in user is refused with permission denied, an authorised release
      writes `status='failed'` plus `unresolved_release_previous_status` and
      `unresolved_release_evidence` with `unresolved_released_by` null and
      `unresolved_released_by_role='service_context'`, and a `succeeded` intent
      is refused outright.
      A genuine late callback that arrives *after* a release attempt still
      settles the payment — release is not a lock.

- [ ] **6.12** **Entitlement evidence:** the same question as 6.5's payment
      replay, asked of every other grant. After the account you signed up in 6.1
      and the payment in 6.5, run:

      ```sql
      -- what has been granted, and does each row say why?
      select kind, subject_table, reason_source, actor_role, reason, created_at
        from public.entitlement_grants order by created_at desc limit 20;

      -- grants nobody explained: a hand-made change, an admin action, or a
      -- client changing their own status. Recognise them or investigate them.
      select kind, subject_table, subject_id, reason, route
        from public.entitlement_grants where reason_source = 'none'
       order by created_at desc limit 20;

      -- what the database will not accept: empty is the healthy answer
      select * from public.entitlement_evidence_anomalies;
      ```

      Expect the paid unlock from 6.5 to appear as `section2_unlock_paid` with an
      evidence pointer at the M-Pesa intent (`reason_source` `declared` or
      `evidence`), the signup to appear as `section2_trial_14d`, and the anomaly
      query to return nothing. To prove the check has teeth, run
      `update public.users set section2_unlocked = true where id = '<a user who never paid>';`
      then `select * from public.entitlement_evidence_anomalies;` — it reports
      `paid_unlock_without_evidence` for that user, and the next tick posts it to
      the channel as CRITICAL. Undo with
      `update public.users set section2_unlocked = false where id = '<that user>';`
      and delete the two ledger rows and the alert row it produced.

      The same assertion runs unattended against a local stack:
      **`node scripts/verify-entitlement-clamp.mjs`** (`supabase start` first; the
      script's header says how to get the chain onto a brand-new stack). It
      creates two accounts, has one of them try to unlock itself over PostgREST
      with its own JWT, proves the attempt changes nothing and records no grant,
      proves a service-role write still unlocks and lands in the ledger pointing
      at the intent that paid for it, and checks the verdict stays quiet. Where
      the stack refuses the write for lack of a privilege, it says so and then
      grants `update` for the length of one check so the clamp itself — the thing
      this is a regression test for — is what decides, putting the grant back
      afterwards.

---

**Rollback note:** the chain is additive/idempotent — re-running is safe. The only breaking change is its profile block (it revokes the broad `users` SELECT in favour of a column list without `display_phone`); if the frontend deploys before 1.1, profile reads return nothing until the chain runs. Deploy order: **SQL first, functions second, frontend third.**
