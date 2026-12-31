# Security documentation

This folder holds the 2026-12-31 evidence audit and the Fastify design. Application code was not changed.

| File | Purpose |
|---|---|
| [SECURITY_AUDIT.md](SECURITY_AUDIT.md) | Re-scored 167 controls: live-today status, closer, priority, and projected status |
| [FASTIFY_BACKEND_DESIGN.md](FASTIFY_BACKEND_DESIGN.md) | When Fastify is and is not justified; phased plan |
| [SECURITY_OVERVIEW.md](SECURITY_OVERVIEW.md) | Current stack and authority boundaries |
| [SECURITY_REQUIREMENTS.md](SECURITY_REQUIREMENTS.md) | How the 167 controls are judged |
| [THREAT_MODEL.md](THREAT_MODEL.md) | Main threats and existing controls |
| [DATA_CLASSIFICATION.md](DATA_CLASSIFICATION.md) | Data classes |
| [AUTHENTICATION.md](AUTHENTICATION.md) | Auth flows and dashboard checks |
| [AUTHORIZATION_MATRIX.md](AUTHORIZATION_MATRIX.md) | Who can do what |
| [SESSION_AND_TOKEN_SECURITY.md](SESSION_AND_TOKEN_SECURITY.md) | Sessions and JWTs |
| [API_SECURITY.md](API_SECURITY.md) | Headers, CORS, Edge Functions |
| [SUPABASE_RLS_POLICIES.md](SUPABASE_RLS_POLICIES.md) | RLS evidence and live checks |
| [FILE_UPLOAD_SECURITY.md](FILE_UPLOAD_SECURITY.md) | Photos and storage |
| [DATA_PRIVACY.md](DATA_PRIVACY.md) | Privacy and free-text rule |
| [PAYMENT_SECURITY.md](PAYMENT_SECURITY.md) | M-Pesa and legacy IntaSend |
| [SECRETS_MANAGEMENT.md](SECRETS_MANAGEMENT.md) | Keys and leakage |
| [DATABASE_SECURITY.md](DATABASE_SECURITY.md) | Grants, RLS, service role |
| [LOGGING_AND_AUDITING.md](LOGGING_AND_AUDITING.md) | Logs and admin audit |
| [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md) | Backups |
| [SECURITY_TESTING.md](SECURITY_TESTING.md) | Tests and CI gaps |
| [VULNERABILITY_MANAGEMENT.md](VULNERABILITY_MANAGEMENT.md) | Patching and scanning |
| [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) | Severity, containment, recovery, ODPC notice |
| [DATA_RETENTION.md](DATA_RETENTION.md) | Current retention behaviour vs proposed periods |

Remediation follows **minimum changes, maximum efficiency**: reuse Supabase Auth, RLS, RPCs, and existing Edge Functions. Fastify is optional and only for operations that still need a server after those closes.
