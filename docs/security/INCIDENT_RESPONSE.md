# Incident response

**Status:** owner-approved documentation (audit item M8).  
**Scope:** MingleMate production — Vercel SPA at `https://minglemate.vercel.app`, Supabase Auth / Postgres 17 / Storage / Edge Functions, M-Pesa Daraja, IntaSend, OneSignal, PostHog, Sentry.  
**Operator:** one owner / super admin. There is no on-call rota.  
**Legal frame:** Kenya Data Protection Act, 2019 (Cap. 411C), especially section 43. This runbook is operational guidance, not legal advice.

Do not paste secret values, access tokens, phone numbers, or message bodies into tickets, chat, or this file.

---

## 1. Roles

| Role | Who | Duty |
|---|---|---|
| Incident lead | The owner | Decide severity, contain, notify, recover, write the review |
| Processors | Supabase, Vercel, Safaricom Daraja, IntaSend, OneSignal, PostHog, Sentry | A processor that learns of a breach must notify the controller without delay and, where reasonably practicable, within **48 hours** (DPA s. 43(3)) |

Privacy contact and legal entity name are still placeholders in `src/pages/Privacy.jsx`. Fill those before a real notice is sent.

---

## 2. Severity

| Level | Meaning | Examples | First action |
|---|---|---|---|
| **SEV-1** | Confirmed or likely unauthorised access to personal data, payment unlock, or admin control | Service-role key leak; RLS off on `users`; forged payment unlock; admin account takeover | Contain immediately. Start the 72-hour ODPC clock if personal data was accessed or acquired and there is a real risk of harm |
| **SEV-2** | Security control failed, exposure not yet confirmed | Edge Function error storm; callback ticket failures; photo bucket made public; Auth CAPTCHA off | Contain the failing path. Preserve logs. Assess whether SEV-1 applies |
| **SEV-3** | Abuse or availability without confirmed data exposure | STK spam, login stuffing, matching job failure, Vercel outage | Rate-limit or pause the path. Watch for escalation |
| **SEV-4** | Near miss or documentation gap | Failed backup, stale secret, noisy Sentry issue | Record and schedule the fix |

If unsure between SEV-1 and SEV-2, treat it as SEV-1 until logs show otherwise.

---

## 3. Detection sources

| Source | What to look at |
|---|---|
| Supabase Auth logs | Failed logins, password resets, new sessions, admin sign-in |
| Supabase API / Postgres logs | RLS denials, unexpected grants, service-role use |
| Edge Function logs | `initiate-payment`, `payment-callback`, `intasend-webhook`, `match-generator`, `send-notification`, `request-account-deletion`, `check-admin`, `health` |
| Payment tables | `payment_intents`, `payment_receipts`, `payment_review_queue`, `refund_review_required` |
| Admin audit | `admin_audit_log` (sensitive reads and later admin actions) |
| Vercel | Deploy history, function/runtime errors, traffic spikes |
| Sentry | Client exceptions; `sendDefaultPii` is false |
| PostHog | Named events only; session recording is off |
| OneSignal | Unexpected push volume |
| User reports | In-app `reports`, email to the privacy contact |
| Provider consoles | Daraja / IntaSend settlement mismatches |

There is no automated pager in the repository. Detection is owner-driven.

---

## 4. Immediate clock

1. Write down **when the owner became aware**. That timestamp starts the DPA clock.  
2. Preserve evidence **before** rotating keys or deleting functions (section 6).  
3. If personal data was accessed or acquired by an unauthorised person **and** there is a real risk of harm to the data subject, notify the **ODPC without delay and within 72 hours** of becoming aware (DPA s. 43(1)(a)). Late notice must include reasons for the delay (s. 43(2)).  
4. Communicate to affected users **in writing within a reasonably practical period**, unless identity cannot be established (s. 43(1)(b)). Notice may be delayed only where necessary and proportionate for prevention, detection, or investigation of an offence (s. 43(4)).  
5. Record facts, effects, and remedial action (s. 43(8)).

ODPC breach form: [https://odpc.go.ke/report-a-data-breach/](https://odpc.go.ke/report-a-data-breach/).

---

## 5. Contain

Do the smallest action that stops further harm.

### 5.1 Credentials

Rotate only the secret that leaked, then anything that secret could mint.

| Secret | Where it lives | Action |
|---|---|---|
| Supabase service role | Edge Function secrets; never `VITE_*` | Dashboard → Settings → API → rotate service role. Update Edge secrets. Redeploy functions that cache env at boot |
| Supabase anon / publishable key | Vercel `VITE_SUPABASE_ANON_KEY` | Rotate if abused. Update Vercel env. Redeploy the SPA |
| JWT signing keys | Supabase Auth | Rotate in dashboard if tokens were forged. Expect all sessions to drop |
| `MPESA_*` | Edge secrets | Rotate Daraja consumer key/secret, passkey, and security credential with Safaricom |
| `INTASEND_SECRET_KEY`, `INTASEND_WEBHOOK_CHALLENGE` | Edge secrets | Rotate in IntaSend. Update Edge secrets |
| `ONESIGNAL_API_KEY` | Edge secrets | Rotate in OneSignal |
| Database password / pooler URL | Owner / GitHub Actions | Rotate in Supabase. Update any stored pooler secret |
| Vercel / GitHub tokens | Owner accounts | Revoke the leaked token |

After rotation, confirm the old value no longer works.

### 5.2 Sessions and accounts

- Compromised user: Supabase Auth → user → sign out all sessions. Force a password reset.  
- Compromised admin: remove the `admin_users` row, sign out all sessions, rotate the password, require MFA before restoring admin.  
- Mass token theft: rotate JWT keys and force global re-login.  
- App logout today is `supabase.auth.signOut()` (current session). Global revoke is a dashboard / Auth Admin action.

### 5.3 Edge Functions

Disable the failing function without deleting evidence:

```bash
# Stop a public webhook or payment path
supabase functions delete <function-name> --project-ref mhdjnhiqahsllbczbzpk
```

Prefer **disable / undeploy** over editing live code during SEV-1. Redeploy the last known-good commit from `main` after containment.

Functions that can change money or entitlements: `initiate-payment`, `payment-callback`, `intasend-webhook`.  
If callbacks must stay up for in-flight M-Pesa, keep `payment-callback` and pause **new** STK by undeploying or failing closed `initiate-payment`.

### 5.4 Database and storage

- Revoke unexpected `GRANT`s. Re-enable RLS if it was turned off.  
- Make `user-photos` private again if it was made public.  
- Pause new signups in Supabase Auth if fake-account abuse is ongoing.  
- Set `app_settings.maintenance_message` so the SPA shows the maintenance banner (`src/App.jsx`).

### 5.5 Frontend

- Roll Vercel production back to the last known-good deployment.  
- Do not ship a hotfix that has not been reviewed if the incident is a bad deploy; rollback first.

---

## 6. Preserve evidence

Before rotation or undeploy, export:

- Supabase Auth, API, Postgres, and Edge Function logs for the incident window  
- Vercel deployment ID and logs  
- Relevant rows: `payment_intents`, `payment_receipts`, `admin_audit_log`, `reports`, `account_deletion_requests`  
- Sentry issue IDs  
- The exact secret **name** that leaked (never the value)

Store the export off the production project. Do not commit dumps. The weekly GitHub dump workflow is manual-only and must not run on a public repository (`.github/workflows/weekly-db-backup.yml`).

---

## 7. Eradicate

1. Remove the cause: leaked key, bad policy, malicious admin row, vulnerable function revision.  
2. Confirm the attacker path is closed with a negative test (cross-user read, forged callback, admin RPC as a normal user).  
3. Search logs for the same indicator after the fix.  
4. If payment state is uncertain, use the existing manual reconciliation path (`docs/MANUAL-PAYMENT-RECONCILIATION.md`). Do not invent unlocks from the React app.

---

## 8. Recover

### 8.1 Application

1. Redeploy Edge Functions from the known-good `main` commit.  
2. Restore the Vercel production deployment if the SPA was rolled back.  
3. Re-enable Auth signup if it was paused.  
4. Clear the maintenance banner.  
5. Smoke-check: login, Discover, payment status, admin login, photo load.

### 8.2 Database restore

Use restore only when integrity is lost (destructive SQL, ransomware, unrecoverable corruption).

Current recovery evidence is weak:

- `docs/BACKUP_PREFLIGHT_REPORT.md` (2026-10-21) verdict: **NOT READY**.  
- `.github/workflows/weekly-db-backup.yml` is manual-only and disabled by design.  
- `docs/ACCOUNT_DELETION_OUTSTANDING_VERIFICATION.md` records that production backup/PITR could not be observed from this environment.

Recovery steps when a backup **does** exist:

1. Restore into an **isolated** database, never over production first.  
2. Check row counts for `users`, `payment_intents`, `messages`, `photos`.  
3. Confirm RLS and grants.  
4. Point a staging SPA at the restore and smoke-test.  
5. Only then restore or fail over production.  
6. Storage objects are **not** in a SQL dump. Restore `user-photos` separately.

### 8.3 SQL rollback snapshots

Some production files carry an explicit rollback block, for example:

- `supabase/sql/production/20261116090000_production_e_gender_lock_bio_limit.ROLLBACK.sql`  
- rollback comments in `20261114120000`, `20261114180000`, `20261115090000`, `20261115120000`

Use a recorded rollback only for the change it names. Do **not** roll back `20261116000000_production_account_deletion.sql` casually: that file tightens foreign keys so payment evidence survives deletion; restoring CASCADE would reintroduce data loss (`docs/ACCOUNT_DELETION_IMPLEMENTATION.md`).

Matching rollback is documented separately in `docs/releases/MATCHING_RELIABILITY_ROLLBACK.md` (revert the Edge Function first; do not drop fencing tables).

---

## 9. Communication

### 9.1 Internal

The owner records: severity, awareness time, systems affected, data categories, containment actions, and whether the 72-hour ODPC notice applies.

### 9.2 ODPC

Notify when DPA s. 43 applies. Include:

- nature of the breach  
- categories and approximate number of data subjects  
- likely consequences  
- measures taken or proposed  
- contact point  

If notice is after 72 hours, attach reasons for the delay.

### 9.3 Users

Write to affected users within a reasonably practical period when s. 43 requires it. Include:

- what happened  
- what data was involved  
- what MingleMate has done  
- what the user should do (reset password, watch M-Pesa, ignore unexpected pushes)  
- privacy contact  

Do not include other users’ data. Do not send notice through a channel that itself leaks the incident details to unrelated users.

User notice is **not** required where appropriate safeguards such as encryption of the affected data apply (s. 43(6)). Do not assume that exception without checking the facts.

### 9.4 Processors and payment providers

- Ask Supabase / Vercel for incident confirmation if their platform failed.  
- If M-Pesa or IntaSend credentials leaked, notify the provider and watch settlement reports.  
- If OneSignal keys leaked, rotate and review recent sends.

---

## 10. Playbooks (short)

### 10.1 Service-role or database password leak

1. Preserve logs.  
2. Rotate the secret. Update Edge secrets. Redeploy functions.  
3. Review Postgres logs for unexpected reads/writes.  
4. Treat as SEV-1 if personal data was reachable with that key.  
5. ODPC / user notice if s. 43 applies.

### 10.2 Forged or unverified payment unlock

1. Pause new payments (`initiate-payment` / IntaSend initiation).  
2. Keep or inspect the callback function logs.  
3. List intents and receipts created in the window.  
4. Reverse entitlements only with evidence.  
5. Notify affected buyers if money or contact data was involved.

### 10.3 Photo bucket made public

1. Set the bucket private. Restore authorized-read policy.  
2. Assume URLs may have been fetched.  
3. Assess SEV-1 if photos of identifiable people were publicly reachable.

### 10.4 Admin account takeover

1. Remove `admin_users` membership. Sign out all sessions.  
2. Review `admin_audit_log` and Auth logs.  
3. Rotate admin password and enable MFA before restoring access.

### 10.5 Bad production SQL

1. Stop further applies.  
2. If a named ROLLBACK file exists, use it.  
3. Otherwise restore from backup into isolation first.  
4. Re-run `supabase/sql/inspect_state.sql` / `audit_rls.sql`.

---

## 11. Post-incident review

Within seven days of recovery, write:

1. Timeline (aware time, contain time, recover time, notice time).  
2. Root cause.  
3. Data categories and number of people affected.  
4. What detection missed.  
5. The control that failed (map to the 167-control audit when that re-score happens).  
6. Fixes shipped and tests added.  
7. Whether ODPC and user notices were sent, and when.  
8. Follow-up owner decisions (backups, MFA, retention jobs).

Keep the review with the preserved evidence. Do not put personal data in the public repository.

---

## 12. DDoS response

1. Confirm the symptom: Vercel 5xx or timeouts, Supabase Auth or PostgREST errors, or a single Edge Function saturating.
2. Use the platform controls already available. Vercel can challenge or block abusive traffic. Supabase can pause a project and Auth rate limits still apply. Do not change production from this document alone.
3. If login, signup, or password reset is the target, confirm Cloudflare Turnstile CAPTCHA is enabled in Supabase Auth and that `VITE_TURNSTILE_SITE_KEY` is set in Vercel. Do not paste the secret.
4. Preserve request logs before rotating keys.
5. If personal data was exposed, escalate to SEV-1.

## 13. Vulnerability response

1. Record the report privately. Do not put exploit details or personal data in a public issue.
2. Reproduce on a non-production copy when possible.
3. Rate severity with section 2.
4. Fix with a reviewed pull request. Do not apply production SQL or deploy Edge Functions until the owner approves.
5. Add a regression test when the fix is testable.
6. After recovery, write the post-incident review in section 11.

## 14. What this runbook does not claim

- Production backups and restore have **not** been proven in the repository evidence cited above.  
- Live Auth, WAF, and log-retention settings remain dashboard checks.  
- The 167-control audit on this branch is **not** re-scored here after admin phases 0–5 and relationship-visibility merges.
