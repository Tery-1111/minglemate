# Security requirements

The master list is the owner’s 167 controls (identity through incident response). Each control is classified in [SECURITY_AUDIT.md](SECURITY_AUDIT.md) as IMPLEMENTED, PARTIAL, MISSING, NOT APPLICABLE, or NEEDS VERIFICATION.

A control is complete only with implementation evidence **and** a test or live observation. Code without a proving test stays PARTIAL.

Product rules that affect classification:

- Chat inserts require `is_bot = true`.
- No user-authored free text is visible to any other user.
- Payment unlocks require trusted server-side provider verification.
