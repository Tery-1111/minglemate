# Supabase RLS policies

Production is hand-applied. `supabase/sql/production/` is the production record; `supabase/migrations/` is the chain/staging lineage.

Recorded production RLS enablement includes `user_blocks`, `payment_intents`, `connect_unlocks`, `conversations`, `section2_*`, `user_responses`, `account_deletion_requests`, `payment_receipts`, `admin_users`, `admin_audit_log`.

Production SQL in this repo does **not** record `ENABLE ROW LEVEL SECURITY` on `users` or `messages`. Live state is NEEDS VERIFICATION. Run `supabase/sql/audit_rls.sql`.

Bot-only insert policy: `supabase/sql/production/20261230120000_production_admin_matches_messages_progress.sql`.

If a table is RLS-off, enable RLS and apply the policies already written. Do not replace RLS with Fastify.
