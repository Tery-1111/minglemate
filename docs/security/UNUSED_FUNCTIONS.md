# Unused function inventory

Date: 2026-12-31. Nothing in this list was deleted. Deletion waits for owner approval of an exact list.

Evidence sources:

- Deployed Edge Functions: Supabase project `mhdjnhiqahsllbczbzpk` function list.
- Callers: `src/`, `supabase/functions/`, and live `cron.job`.
- Database functions: live `public` functions, triggers, event triggers, and `cron.job`.
- Client execute: `has_function_privilege` for `anon` and `authenticated`.

## Edge Functions

Deployed and still called:

| Function | Evidence it is used |
| --- | --- |
| `initiate-payment` | `src/pages/Payment.jsx` invokes it. |
| `payment-callback` | Daraja callback. `verify_jwt` is off. |
| `match-generator` | `src/pages/Admin.jsx` invokes it. Cron job `weekly-match-generation` posts to it. |
| `send-notification` | Deployed. No current `src/` caller was found. It is not listed as unused because a missing caller in this repository is not proof that nothing invokes it. NEEDS OWNER CONFIRMATION before treating it as unused. |
| `request-account-deletion` | `src/pages/Settings.jsx` invokes it. |

Deployed, with no caller in the current app:

| Function | Evidence |
| --- | --- |
| `check-admin` | Deployed, version 2, `verify_jwt` on. Source returns HTTP 410 and `isAdmin: false`. No `src/` invoke. Admin checks use `am_i_admin()`. |
| `intasend-webhook` | Deployed, version 8, `verify_jwt` off. No `src/` invoke. Current checkout uses `initiate-payment`. Docs say this webhook remains for historical IntaSend purchases. |

In the repository and not deployed:

| Function | Evidence |
| --- | --- |
| `health` | `supabase/functions/health/index.ts` exists. It is not in the production function list. It calls `admin_stats_counts`, which is not a live `public` function. |

## Database functions with no app, trigger, cron, or other public-function caller

These are live on production. None were dropped.

| Function | Client execute | Other evidence |
| --- | --- | --- |
| `add_to_match_queue(uuid)` | anon and authenticated can execute | No `src/` or Edge Function reference. Not a trigger. Not in `cron.job`. |
| `calculate_compatibility(uuid, uuid)` | anon and authenticated can execute | No `src/` or Edge Function reference. `supabase/sql/production/20261022180000_production_section1_responses.sql` already describes it as unused. |
| `get_bulk_compatibility_scores(uuid, uuid[])` | anon and authenticated can execute | Same production note as `calculate_compatibility`. |
| `get_match_drivers(uuid, uuid)` | anon and authenticated can execute | No `src/` or Edge Function reference. |
| `generate_match_explanation(uuid, uuid)` | anon and authenticated can execute | No `src/` or Edge Function reference. |
| `check_for_match(uuid, uuid)` | anon and authenticated can execute | No `src/` or Edge Function reference. |
| `check_campus_health()` | anon and authenticated can execute | No `src/` or Edge Function reference. Not in `cron.job`. |
| `check_ecosystem_health()` | anon and authenticated can execute | No `src/` or Edge Function reference. Not in `cron.job`. |
| `track_success(integer[])` | anon and authenticated can execute | No `src/` or Edge Function reference. |
| `update_question_effectiveness(uuid)` | anon and authenticated can execute | No `src/` or Edge Function reference. |
| `calculate_and_track_match(uuid)` | clients cannot execute | Production SQL `20261115090000_production_section_c_function_permissions.sql` calls it dead code. No caller found. |
| `get_admin_match_stats()` | clients cannot execute | Phase 0 revoked client execute. No `src/` caller. |
| `admin_update_user_status(uuid, text)` | clients cannot execute | Phase 0 revoked client execute. No `src/` caller. |
| `increment_questions_discussed(uuid, uuid)` | clients cannot execute | No `src/`, trigger, or cron caller found. |

Not unused:

- `archive_completed_chats()` is called by cron job `nightly-chat-cleanup`. Clients can still execute it.
- `run_weekly_matchmaking()` is called by cron job `weekly-tuesday-matchmaking`. Clients can still execute it.
- `generate_tuesday_matches()` is called by cron job `calculate-weekly-matches`. Clients cannot execute it.
- `rls_auto_enable()` is the function of event trigger `ensure_rls`.
- `is_admin()` is executable by authenticated users and is used by admin RPCs.

## Live observation outside this inventory

On 2026-12-31 the production database did not contain `get_profile_for_viewer`, `users_are_connected`, or `my_blocked_users`. PR #55 is merged in git. That SQL is a separate apply step and was not part of this change.
