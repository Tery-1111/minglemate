# Rule change log

This log covers the admin and visibility work shipped on 2026-12-31:

- PR #46, phase 0 security, merged and live
- PR #49, phase 0b structured profile, merged and live
- PR #47, phase 1 RBAC, merged and live
- PR #51, phase 2 moderation, merged and live
- PR #52, phase 3 dashboard, merged and live
- PR #53, phase 4 payments, merged and live
- PR #54, phase 5 content, merged and live
- PR #55, relationship visibility, merged
- PR #58, user_photos integer slot_key hotfix, merged
- PR #56, four security fixes (H1, H2, M4, H7), merged and not applied to production
- Security audit items M1, M2, M3, M5, L1, L2, L3, L4, merged
- Campus server-side trigger, applied to production 2026-12-31 17:59:49 EAT

Each entry states the behaviour first, then the object name and the PR.

## A. Pre-existing rules that were changed or removed

### PR #46 — phase 0 security

1. Signed-in users could insert their own token-purchase rows. They can now only read those rows. Inserts are limited to the service role.
   - Objects: policy `Users can insert own token purchases` dropped; grants on `public.token_purchases`.

2. Signed-in users could insert gift-transaction rows. They can now only read those rows. Inserts are limited to the service role.
   - Objects: policy `Users can insert gift transactions` dropped; grants on `public.gift_transactions`.

3. Signed-in users could write payment rows. Client insert, update, and delete on payments are revoked.
   - Object: grants on `public.payments`.

4. A user could update payment-related fields on their match signal. Clients may now update only `is_interested`. Other signal updates are rejected by a trigger.
   - Objects: grants on `public.match_signals`; function and trigger `guard_match_signals_payment_fields` / `trg_guard_match_signals_payment_fields`; policy `Allow users to handle their own signals` recreated so a user can update only their own signal row.

5. Signed-in users could write app settings, system alerts, and notifications. Those writes are revoked. Signed-in users can still read notifications.
   - Objects: grants on `public.app_settings`, `public.system_alerts`, `public.notifications`.

6. Any signed-in user could read every photo row. A user can now read another person's photos only when `can_view_user_photos` allows it: self, a Section 2 partner, or a current Discover candidate. Phase 5 later added the hidden-photo check to that same function.
   - Objects: policy `Users can read all photos` dropped; policy `photos_select_authorized` created on `public.photos`.

7. Any signed-in user could read the user-photo grid. The same `can_view_user_photos` check now applies.
   - Objects: policy `Authenticated users can view user grid photos` dropped; policy `user_photos_select_authorized` created on `public.user_photos`.

8. A report could be filed after a non-bot message or a contact unlock. A report can now also be filed when the two users are paired, including when the only messages are bot prompts.
   - Object: policy `reports_insert_after_contact` on `public.reports`.

9. Message inserts already required the sender to be the signed-in user. The insert policy now also requires `is_bot = true`, a pairing, no block, and a conversation that is not locked or unmatched. A trigger rejects any non-bot insert.
   - Objects: policy `messages_insert_own_sender`; function and trigger `enforce_bot_only_messages` / `trg_enforce_bot_only_messages`.

10. Anonymous clients could insert or delete messages. Those grants are revoked.
    - Object: grants on `public.messages`.

11. The messages `is_bot` default is set to false.
    - Object: column default on `public.messages.is_bot`.

12. Legacy admin functions that did not check `admin_users` are no longer executable by clients. `admin_update_user_status` is also revoked from the service role. `get_admin_match_stats` is revoked from clients.
    - Objects: `public.admin_update_user_status(uuid, text)`, `public.get_admin_match_stats()`.

13. Public functions that had a mutable search path are pinned to `public`. Trigger functions are no longer executable by `anon` or `authenticated`.
    - Objects: public functions and trigger functions present at apply time, including `handle_new_user`, `grant_initial_free_trial`, and `rls_auto_enable` when those functions exist.

14. The `check-admin` Edge Function previously answered whether the caller matched `ADMIN_UUID`. The deployed source in this PR returns HTTP 410 and `isAdmin: false`. Admin membership is `am_i_admin()`.
    - Object: `supabase/functions/check-admin/index.ts`.

15. The admin screen no longer calls the admin list RPCs until the server-side admin check succeeds. Chat no longer offers a free-text send, retry, or discard path; the remaining conversation UI is the guided bot flow.
    - Objects: `src/pages/Admin.jsx`, `src/pages/Chat.jsx`.

### PR #49 — phase 0b structured profile

16. Other users could read `bio` from `profiles_public`. The view no longer includes `bio`. It still includes full name, age, gender, interests, campus, residence type, profile status, Section 1 completion, and created time.
    - Object: view `public.profiles_public`.

17. Signed-in users could select `bio` and `profile_prompts` on `public.users`. Those column reads are revoked. The owner still reads them through `my_profile()`.
    - Object: column grants on `public.users`.

18. The active-profile read policy applied to the public role, including anonymous callers. It now applies only to signed-in users, and still allows a signed-in user to read granted columns of every active profile.
    - Object: policy `Allow public read access for active profiles` on `public.users`.

19. A signed-in user could update their own bio. Bio updates from the client are revoked, and the display-name trigger rejects a client bio change.
    - Objects: update grant on `public.users.bio`; function and trigger `guard_display_name` / `trg_guard_display_name`.

20. A display name could be saved without the new character checks. A changed name must be 2 to 60 characters, use the allowed letter pattern, and must not contain a URL, `@`, or a run of 7 or more digits. `looking_for`, when set, must be one of the four predefined choices.
    - Object: `public.guard_display_name()`.

21. Onboarding required a trimmed bio of at least 50 characters. That bio check was removed from the missing-item list, and the contact step no longer treated bio as required.
    - Objects: `public.onboarding_missing_row(public.users)`, `public.onboarding_status()`.

22. Match detail and match cards stopped selecting or showing bio. Profile editing stopped writing bio and showed an existing bio as private. Profile setup stopped requiring or saving a bio, and added the display-name character check. The onboarding contact label no longer mentions bio.
    - Objects: `src/pages/MatchDetail.jsx`, `src/pages/Matches.jsx`, `src/pages/Profile.jsx`, `src/pages/ProfileSetup.jsx`, `src/lib/onboarding.js`.

23. Signed-in users could read report rows, including report text. Client select on reports is revoked.
    - Object: grant on `public.reports`.

### PR #47 — phase 1 RBAC

24. Admin access was membership in `admin_users` with no role split. Each admin row now has a role: `super_admin`, `support`, or `moderator`. The owner account is set to `super_admin`. Rows with no role become `support`.
    - Object: `public.admin_users.role`.

25. An admin RPC could run at aal1. Privileged admin RPCs now require aal2. `am_i_admin()` still reports membership at aal1 and tells the admin screen when MFA is required.
    - Objects: `public.admin_has_permission(text)`, `public.admin_require_permission(text)`, `public.am_i_admin()`.

26. `is_admin()` and `am_i_admin()` are recreated. `am_i_admin()` now returns the role, assurance level, and whether MFA is still required.
    - Objects: `public.is_admin()`, `public.am_i_admin()`.

27. Existing admin RPCs are recreated so each one checks a permission instead of membership alone. Support can read users, user detail, payments, and the dashboard. A moderator can read users, user detail, reports, and the dashboard, and can moderate reports. Only a super admin has the unrestricted permission set.
    - Objects: `admin_overview`, `admin_add_campus`, `admin_set_campus_active`, `admin_set_campus_matching`, `admin_users_list`, `admin_user_detail`, `admin_matches_list`, `admin_reports_list`, `admin_set_maintenance_message`.

28. User detail previously returned bio to any admin who could open the record. Phase 1 still returns bio in that profile object. The later bio restriction is in PR #55, not in this PR.
    - Object: `public.admin_user_detail(uuid, text[], text)`.

29. Audit rows could be updated or deleted, and the old foreign key tied them to a current admin row. Audit rows are append-only. Updates and deletes are revoked, including from the service role. The admin foreign key is dropped so a log row survives admin removal.
    - Objects: `public.admin_audit_log`; function and trigger `admin_audit_log_immutable` / `trg_admin_audit_log_immutable`.

30. The match generator is updated in this PR. The SQL permission change is the admin RPC gate above.
    - Object: `supabase/functions/match-generator/index.ts`.

31. The admin screen adds MFA enrollment and challenge, role management, and an audit view. Tabs are shown by role.
    - Object: `src/pages/Admin.jsx`.

### PR #51 — phase 2 moderation

32. Discover previously returned up to 5 candidates by the earlier eligibility rules. The recreated function also excludes suspended, paused, and restricted accounts, both as the viewer and as the candidate. It still returns id, full name, and age.
    - Object: `public.discover_candidates()`.

33. Message inserts already required bot-only paired sends. The recreated insert policy also rejects a send when either account is restricted.
    - Object: policy `messages_insert_own_sender` on `public.messages`.

34. The admin user list gains suspended and restricted filters.
    - Object: `public.admin_users_list(...)`.

35. The match generator skips restricted users.
    - Object: `supabase/functions/match-generator/index.ts`.

36. The admin screen adds restrict, suspend, and reactivate actions, plus suspended and restricted filters. Settings adds an appeal form and a support email link.
    - Objects: `src/pages/Admin.jsx`, `src/pages/Settings.jsx`.

### PR #52 — phase 3 dashboard

37. No pre-existing access rule is changed in the phase 3 SQL. The new dashboard function is listed in section B. The admin screen adds the dashboard view.
    - Object: `src/pages/Admin.jsx`.

### PR #53 — phase 4 payments

38. No pre-existing payment settlement rule is changed. The new admin payment functions are listed in section B. Reconciliation can only clear a refund-review flag, and only a super admin or the service role may do that.
    - Object: `public.admin_reconcile_payment(uuid, text, text)`.

39. The admin screen adds payment lists, receipts, the review queue, entitlement history, and the reconcile action.
    - Object: `src/pages/Admin.jsx`.

### PR #54 — phase 5 content

40. Photo visibility still used self, Section 2 partner, or Discover candidate. The recreated function also hides every photo of a user when any of that user's photos is marked hidden.
    - Object: `public.can_view_user_photos(text)`.

41. Section 1 and Section 2 screens load the published question bank and fall back to the built-in questions if the load fails.
    - Objects: `src/pages/Section1.jsx`, `src/pages/Section2.jsx`, `src/lib/questionnaire.js`.

42. The app shows an active announcement banner. The admin settings tab can publish a predefined announcement, toggle feature flags, edit platform settings, and hide a reported user's photos.
    - Objects: `src/App.jsx`, `src/pages/Admin.jsx`.

### PR #55 — relationship visibility, not applied

43. A signed-in user could read granted columns of every active profile, including full name, interests, campus, and residence type. Those other-user row reads are closed. A user can still read their own row. Other profiles are returned only by `get_profile_for_viewer`.
    - Objects: policies `Allow public read access for active profiles` and `Users can read paired users profiles` dropped on `public.users`.

44. Discover returned id, full name, and age. It now returns id, first name, and age. The first name is the first word of `full_name`.
    - Object: `public.discover_candidates()`.

45. Photo access was all-or-nothing for a viewer who passed `can_view_user_photos`. A Discover viewer can now read only a facial photo. A connected user can read facial and full-body photos. A block denies both. Hidden photos stay hidden from other users.
    - Objects: `public.can_view_user_photos(text)` recreated to mean facial access; policies `photos_select_authorized` and `user_photos_select_authorized`; storage policy `user_photos_authorized_read`.

46. A Section 2 partner could read the other person's answers whenever the pair was connected. The other person's answers are now readable only when both people have answered all 20 questions. A block still denies the read. A user can still read their own answers.
    - Object: policy `section2_responses_select_own_or_partner` on `public.section2_responses`.

47. Phase 0b blocked client bio writes. The owner may update bio again. A new or changed bio must be at most 300 characters and must pass the contact-info check. The same contact-info check applies to prompt answers. Prompt answers stay limited to 280 characters and 3 prompts.
    - Objects: update grant on `public.users.bio`; `public.guard_display_name()`.

48. Phase 0b removed the onboarding bio requirement. Onboarding again requires a trimmed bio of at least 50 characters, the rule that existed before phase 0b. The contact screen again requires that bio and saves it. The phase 0b test assertion that ProfileSetup must not write a bio is updated to the restored rule.
    - Objects: `public.onboarding_missing_row(public.users)`, `public.onboarding_status()`, `src/pages/ProfileSetup.jsx`, `src/lib/onboarding.js`.

49. User detail returned bio to support and moderators. Those roles no longer receive bio or prompt answers. A super admin receives them only when the request includes the `bio` category and a reason of at least 4 characters.
    - Object: `public.admin_user_detail(uuid, text[], text)`.

50. Discover, matches, match detail, chat, messages, force connect, match celebration, and payment now ask `get_profile_for_viewer` and show the first name. Match cards and the opened-match header show the facial photo. The full-body photo is shown on the Section 2 comparison when the database returns it. Profile editing can save a bio again.
    - Objects: `src/pages/Discover.jsx`, `src/pages/Matches.jsx`, `src/pages/MatchDetail.jsx`, `src/pages/Chat.jsx`, `src/pages/Messages.jsx`, `src/pages/ForceConnect.jsx`, `src/pages/MatchCelebration.jsx`, `src/pages/Payment.jsx`, `src/pages/Profile.jsx`, `src/components/Section2Comparison.jsx`.

## B. New rules created

### PR #46

1. Payment callbacks can record an IntaSend invoice once. Clients cannot read or write that record.
   - Object: table `public.intasend_webhook_events`.
2. The IntaSend webhook verifies the callback and records the event.
   - Objects: `supabase/functions/intasend-webhook/index.ts`, `supabase/functions/intasend-webhook/verify.js`.
3. Reports gain a `created_at` column when it is missing.
   - Object: `public.reports.created_at`.

### PR #49

4. No new access object is created. The phase recreates existing profile, onboarding, and report rules listed in section A.

### PR #47

5. Admin actions are allowed or denied by role and permission, and only at aal2.
   - Objects: `public.admin_has_permission(text)`, `public.admin_require_permission(text)`, `public.admin_current_role()`, `public.admin_jwt_role()`, `public.admin_jwt_aal()`.
6. Admin actions write an audit row with action, target, before and after state, reason, and result.
   - Object: `public.admin_write_audit(...)`.
7. Repeated admin calls are rate-limited.
   - Objects: `public.admin_rate_limit(text, integer)`, table `public.admin_rpc_rate`.
8. Denied admin attempts can be recorded separately from the main audit log.
   - Object: table `public.admin_denied_audit`.
9. A super admin can list roles, change a role with a reason, and read the audit log.
   - Objects: `public.admin_list_roles()`, `public.admin_set_role(uuid, text, text)`, `public.admin_audit_list(integer, integer)`.

### PR #51

10. A restriction, suspension, or warning can be recorded against a user. Clients cannot read or write that table directly.
    - Object: table `public.user_sanctions`.
11. A restricted or suspended account is treated as restricted.
    - Object: `public.user_is_restricted(uuid)`.
12. Moderators can work a report queue, update a report, sanction a user, reactivate a user, and read a user timeline.
    - Objects: `admin_reports_queue`, `admin_report_update`, `admin_sanction_user`, `admin_reactivate_user`, `admin_user_timeline`.
13. A signed-in user can submit an appeal and read their own appeals.
    - Objects: table `public.moderation_appeals`; policies `appeals_insert_own` and `appeals_select_own`; function `public.submit_moderation_appeal(text)`.
14. Reports gain category, evidence, status, assignee, notes, and decision columns when those columns are missing.
    - Object: `public.reports`.

### PR #52

15. An admin with dashboard permission can read dashboard metrics.
    - Object: `public.admin_dashboard_metrics()`.

### PR #53

16. Payment readers can list payments, receipts, the review queue, and one user's entitlement history.
    - Objects: `admin_payments_list`, `admin_payment_receipts_list`, `admin_payment_review_list`, `admin_entitlement_history`.
17. A super admin can clear a refund-review flag with a reason. The action does not move money.
    - Object: `public.admin_reconcile_payment(uuid, text, text)`.

### PR #54

18. Published questionnaires, the active announcement, and feature flags can be read through public RPCs. The underlying tables are not client-readable.
    - Objects: tables `questionnaire_questions`, `announcements`, `feature_flags`, `platform_settings`; functions `public_questionnaire`, `public_active_announcement`, `public_feature_flags`.
19. A super admin can edit the questionnaire list, set an announcement, set a feature flag, and set a platform setting with a reason.
    - Objects: `admin_questionnaire_list`, `admin_set_announcement`, `admin_set_feature_flag`, `admin_platform_settings`, `admin_set_platform_setting`.
20. Photos gain a hidden flag. A moderator can hide a reported user's photos, and that hide is audited.
    - Objects: `public.photos.hidden`, `public.user_photos.hidden`, `public.admin_hide_reported_content(uuid, text)`.

### PR #55

21. Two users are connected when they are Section 2 partners: First Connect, Force Connect, Tier 1, or Tier 2, with blocks and unmatched conversations excluded.
    - Object: `public.users_are_connected(uuid, uuid)`.
22. A viewer receives profile fields according to the relationship. A non-connected viewer receives first name and age only when that person is in the viewer's current Discover five, using the same `discover_candidates` gate as photo access. A connected viewer also receives interests, campus name, residence type, and unflagged bio and prompts. Phone and email are not included. Owner-approved.
    - Object: `public.get_profile_for_viewer(uuid)`.
23. Bio and prompt text are rejected when they contain a phone number, email, URL or domain, `@` handle, or a contact-app mention.
    - Object: `public.profile_text_violation(text)`.
24. Existing bios and prompt answers that fail that check are flagged and left unchanged. A flagged bio or prompt set is hidden from other users.
    - Objects: `public.users.bio_flagged`, `public.users.prompts_flagged`.
25. Photo access can be checked for one photo kind, and a storage object name is classified as facial or full-body from its file name.
    - Objects: `public.can_view_user_photo(text, text)`, `public.can_read_profile_photo_object(text)`.
26. Section 2 comparison requires both users to have 20 distinct answers numbered 1 through 20.
    - Object: `public.section2_both_complete(uuid, uuid)`.
27. A super admin can list flagged bios and prompts, and can clear those flags with a reason. The clear is audited.
    - Objects: `public.admin_flagged_profile_text()`, `public.admin_clear_profile_text_flag(uuid, text)`.
28. The first word of a full name is available as a helper.
    - Object: `public.profile_first_name(text)`.
29. The blocker can read the first name of people they blocked. The blocked person receives nothing from that list.
    - Object: `public.my_blocked_users()`.

## PR #55 owner-approved decisions

These shipped with PR #55.

1. OWNER-APPROVED: already active or paused profiles are not sent back through onboarding when the restored bio rule is unmet. Live count on 2026-12-31: 0 active users have a trimmed bio shorter than 50 characters.
2. OWNER-APPROVED: first name and age are returned only for the viewer's current Discover five and for established connections. Other active users receive nothing.
3. OWNER-APPROVED: gender, looking-for, profile status, and join date stay hidden from other users.
4. OWNER-APPROVED: the blocker sees the blocked person's first name in their own block list. Only the blocker sees that name. The blocked person gets nothing.
5. OWNER-APPROVED: campus is shown to a connection as the campus name.

NEW RULE (owner-approved 2026-12-31 17:32 EAT). In the legacy public.user_photos table, slot 1 is the facial photo and follows the PR #55 facial rules. Slots 2-6 are visible only to their owner, hidden from Discover viewers and from connections. The cause was that slot_key is an integer, so the old expression failed. can_view_user_photo itself is unchanged.

## Four security fixes — changed pre-existing rules

1. A signed-in user could insert or update their own `campus_id`. Clients can no longer write `campus_id`. Campus is set only when a previously unverified email becomes verified, and only when `campus_id` is still empty.
   - Objects: column grants on `public.users.campus_id`; trigger `trg_set_campus_on_verification` on `auth.users`.
2. Profile setup wrote `campus_id` from the email-domain lookup. It no longer sends `campus_id`.
   - Object: `src/pages/ProfileSetup.jsx`.
3. The `user-photos` and `profile_photos` buckets had no file size or MIME limit. Both now allow at most 5 MB and only `image/jpeg`, `image/png`, and `image/webp`.
   - Object: `storage.buckets`.
4. The migration chain already defined a message limit of 60 messages per sender per rolling hour, but live production had no `messages_rate_limit` trigger. OWNER-APPROVED 2026-12-31: the installed limit is 30 messages per sender per rolling hour.
   - Objects: `public.enforce_message_rate_limit()`, trigger `messages_rate_limit` on `public.messages`.
5. `send-notification` sent the caller-supplied `heading` and `message`. It now ignores those fields and sends fixed wording for a known notification type. The function is not deployed by this change.
   - Object: `supabase/functions/send-notification/index.ts`.

## Four security fixes — new rules

1. A verified email maps to a campus when the domain matches `campuses.email_domain`.
   - Object: `public.campus_id_for_verified_email(uuid)`.
2. Verification fills an empty campus and leaves an existing campus unchanged.
   - Object: `public.set_campus_on_verification()`.
3. OWNER-APPROVED 2026-12-31: a one-time backfill sets `campus_id` from `campuses.email_domain` only when `campus_id` is null and the verified email domain matches. Live count at approval: 2 users. The 1 user whose campus does not match the email domain is left unchanged.
   - Object: `supabase/sql/production/20261231270000_production_security_h1_h2_m4_h7.sql`.

## Four security fixes — owner decisions

1. OWNER-APPROVED: notification texts, as written:
   - `force_connect`: heading `MingleMate`, body `Force Connect: someone connected with you.`
   - `weekly_match`: heading `MingleMate`, body `Your weekly matches are ready.`
   - `new_match`: heading `New Match Alert`, body `You have a new match.`
   - `message`: heading `MingleMate`, body `You have a new message.`
2. OWNER-APPROVED: message rate limit is 30 per sender per rolling hour.
3. OWNER-APPROVED: backfill the 2 users whose campus is empty and whose verified email domain matches. Leave the 1 mismatched campus unchanged.

## Security audit items — changed pre-existing rules

1. Edge Functions that received an unknown browser Origin previously answered with the production origin in `Access-Control-Allow-Origin`. They now return HTTP 403 and no allow-origin header. A request with no Origin, including the payment callback path and the match-generation cron, is unchanged.
   - Objects: `send-notification`, `initiate-payment`, `match-generator`, `request-account-deletion`, `check-admin`, `intasend-webhook`.
2. `check-admin` and `intasend-webhook` previously sent `Access-Control-Allow-Origin: *`. They now use the same allow list.
   - Objects: `supabase/functions/check-admin/index.ts`, `supabase/functions/intasend-webhook/index.ts`.
3. Unexpected Edge Function failures and photo upload failures could return internal error text to the client. The client now receives a generic message. The detail stays in the server or browser console.
   - Objects: the Edge Functions above, `src/pages/Photos.jsx`, `src/pages/PhotoUpload.jsx`.
4. The signup trigger created the profile row and the 14-day trial, and stored no terms record. Email signup now also stores `terms_accepted_at` and `terms_version` when the signup metadata says the current version was accepted.
   - Object: `public.handle_new_user()`.

## Security audit items — new rules

1. `public.users` has `terms_accepted_at` and `terms_version`. Clients cannot select, insert, or update those columns.
2. Settings has a separate action, Sign out of all devices, which calls `supabase.auth.signOut({ scope: 'global' })`. The existing Log out action still calls `signOut()` with the default scope.
3. CI runs the read-only RLS audit checks, the EXIF strip test, and the existing secret-free security scripts that were previously outside CI.
4. Dependabot opens weekly update pull requests for npm and GitHub Actions.

## Security audit items — owner decisions and remaining confirmations

1. OWNER-APPROVED 2026-12-31: terms version is stored as `unversioned` because the Terms page still says Effective Date: [INSERT DATE].
2. NEEDS OWNER CONFIRMATION: Google sign-in does not use the terms checkbox, so those new users are stored with null acceptance. 8 existing users were not marked accepted.
3. NEEDS OWNER CONFIRMATION: a direct Auth signup that omits the metadata still creates an account, with null acceptance.
4. NEEDS OWNER CONFIRMATION: Vercel preview URLs other than `https://minglemate-ax7f.vercel.app` are not on the CORS allow list.
5. NEEDS OWNER CONFIRMATION: deletion of any unused function waits for approval of the exact list in `docs/security/UNUSED_FUNCTIONS.md`.
6. NEEDS OWNER CONFIRMATION: production did not contain the PR #55 visibility functions on 2026-12-31, although that pull request is merged in git.

## Campus server-side — changed rules

CHANGED (owner-approved 2026-12-31 17:56 EAT). A client update of `campus_id` is now silently ignored instead of denied. The `UPDATE (campus_id)` grant is restored so the old profile form can save. The stored campus stays as it was.
- Objects: `public.enforce_campus_server_side()`, trigger `trg_campus_server_side` on `public.users`, grant `UPDATE (campus_id)` on `public.users` to `authenticated`.

## Campus server-side — new rules

NEW (owner-approved 2026-12-31 17:56 EAT). A client insert derives `campus_id` from the verified email through `public.campus_id_for_verified_email`. A submitted campus is not stored.
- Object: trigger `trg_campus_server_side` on `public.users`.

## Password length and Edge Function body cap — changed rules

1. CHANGED (owner-approved 2026-12-31). Signup and password reset previously accepted any non-empty password and left the minimum to Supabase Auth. The frontend now requires at least 8 characters. Existing users are not forced to change a shorter password.
   - Objects: `src/pages/Signup.jsx`, `src/pages/ResetPassword.jsx`, `src/lib/password.js`.
2. NEW (owner-approved 2026-12-31). `initiate-payment`, `intasend-webhook`, `payment-callback`, and `send-notification` reject a body over 64 KB with HTTP 413 and a generic error. `check-admin`, `match-generator`, and `request-account-deletion` do not read a request body, so they are unchanged.
   - Object: `supabase/functions/_shared/readBody.ts`.

## CSP script-src — changed rules

CHANGED (owner-approved 2026-12-31). `script-src` previously allowed `'unsafe-inline'`. It now allows `'self'`, `https://challenges.cloudflare.com`, `https://cdn.onesignal.com`, and `https://us-assets.i.posthog.com`. The OneSignal bootstrap moved from an inline script to `/onesignal-init.js`. `connect-src` also allows `https://api.onesignal.com`, which the OneSignal SDK calls after it loads, and `https://us-assets.i.posthog.com`, which PostHog uses for remote config. `script-src` allows `https://us-assets.i.posthog.com` because PostHog loads `config.js` from that host. `style-src` is unchanged.
- Objects: `vercel.json`, `index.html`, `public/onesignal-init.js`.

## Photo verification and random filenames — changed and new rules

1. NEW (owner-approved 2026-12-31). A photo is visible to anyone other than its owner only after `verify-photo` confirms the stored bytes are JPEG, PNG, or WebP and sets `photos.verified`. An invalid file is deleted and the user sees an error. The owner can still see their own unverified photo. PR #55 relationship rules are otherwise unchanged.
   - Objects: `public.photos.verified`, `public.can_view_user_photo`, `supabase/functions/verify-photo`.
2. CHANGED (owner-approved 2026-12-31). New uploads previously used a fixed or timestamped file name. New uploads use `crypto.randomUUID()` in the file name, still inside the user's folder. Existing objects are untouched. The file name keeps the `facial_` or `full_body_` prefix so the existing storage visibility fallback still knows the photo kind.
   - Objects: `src/pages/Photos.jsx`, `src/pages/PhotoUpload.jsx`.

## Terms acceptance gate — changed and new rules

1. NEW (owner-approved 2026-12-31). A signed-in user whose `terms_accepted_at` is null sees a one-time accept screen before using the app. Accepting calls `accept_terms()`, which sets the timestamp and version `unversioned` on the server. This does not send anyone back to onboarding.
   - Objects: `src/pages/AcceptTerms.jsx`, `src/components/AuthGuard.jsx`, `public.accept_terms()`, `public.my_terms_accepted()`.
2. CHANGED (owner-approved 2026-12-31). A client insert or update can no longer set `terms_accepted_at` or `terms_version`. Email signup still records acceptance through `handle_new_user()` from the existing checkbox metadata.
   - Object: trigger `trg_users_protect_terms`.

## Denied-access logging and HTTP methods — changed and new rules

1. NEW (owner-approved 2026-12-31). Denied access is recorded in `public.security_events` with user id, function name, reason, and timestamp. Users cannot read the table. It is append-only. Super admins can list it from the admin audit tab.
   - Objects: `public.security_events`, `public.admin_require_permission`, `supabase/functions/_shared/securityEvent.ts`.
2. CHANGED (owner-approved 2026-12-31). `initiate-payment`, `send-notification`, `match-generator`, `check-admin`, and `health` previously accepted methods they do not use. They now return HTTP 405. OPTIONS stays available for CORS. `payment-callback` and `intasend-webhook` keep their existing method behaviour. `request-account-deletion` already returned 405.
   - Objects: the Edge Functions named above.

## Access token expiry — documented dashboard change

No rule change in this repository. Owner-approved 2026-12-31. The access token expiry will be lowered from 3600 seconds to 900 seconds in the Supabase dashboard. The frontend already refreshes the session automatically. See `docs/security/JWT_EXPIRY.md`.

## Turnstile CAPTCHA — UI only

No rule change. Owner-approved 2026-12-31 19:11 EAT. Confirmation-code resend now sends the Turnstile token, and each auth screen resets the widget after an attempt because the token is single-use. With no site key, submission is still allowed.
- Objects: `src/pages/Login.jsx`, `src/pages/VerifyCode.jsx`, `src/pages/Signup.jsx`, `src/pages/ForgotPassword.jsx`, `src/components/Turnstile.jsx`.




