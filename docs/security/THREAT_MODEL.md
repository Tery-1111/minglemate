# Threat model

| Threat | Current control | Residual |
|---|---|---|
| Account takeover | Password + email confirm + Turnstile UI | MFA missing; Auth dashboard unverified |
| Cross-user data read | Column grants, pairing helpers, contact RPC | Live `users`/`messages` RLS unverified; bio visible to matches |
| Forged payment unlock | `payment-callback` ticket + amount | Legacy `intasend-webhook` reported unsafe |
| Admin abuse | `admin_users` + `is_admin()` RPCs | No admin MFA; suspend RPC missing |
| Photo leak | Private bucket + signed URLs | Client-only size/type checks |
| XSS token theft | React escape + CSP | Session in JS storage; CSP `unsafe-inline` |
| Backup loss | Provider backups unverified | GitHub dump workflow disabled |

Smallest closes are in the audit backlog. Do not add Fastify to mitigate threats RLS or Edge Functions already cover.
