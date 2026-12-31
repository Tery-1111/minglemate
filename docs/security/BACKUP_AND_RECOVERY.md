# Backup and recovery

`docs/BACKUP_PREFLIGHT_REPORT.md` (2026-10-21) concluded backups were not ready. `.github/workflows/weekly-db-backup.yml` is manual-only and commented as disabled. A database dump does not include storage objects or Auth settings.

Smallest close: enable Supabase scheduled backups / PITR if the plan includes them; export storage separately; perform one restore test to staging; write RPO/RTO.

Do not enable the GitHub dump workflow on a public repo. Dumps contain personal data.

Incident restore steps: [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md).
