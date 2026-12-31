# Logging and auditing

`admin_audit_log` records sensitive admin detail reads. Payment intents carry bookkeeping and review flags. Sentry drops PII.

Edge Functions log with `console.error`. There is no request-id standard and no app-level authz deny log.

Smallest closes: JSON logs on existing functions; confirm dashboard log access and retention; write audit rows from any new admin status RPC. Do not stand up a new log platform first.
