# Authorization matrix

| Actor | Allowed | Mechanism |
|---|---|---|
| Anonymous | Marketing pages; Auth endpoints | No `users` SELECT for anon (production contact SQL) |
| Authenticated user | Own row, paired profiles as policy allows, own answers, bot messages, own photos | RLS, grants, RPCs |
| Matched user | Partner public profile fields, authorized photos, Section 2 partner answers | `users_are_paired` / `is_section2_partner` |
| Connect buyer | Consented contact snapshot | `get_unlocked_contacts` |
| Admin | Campus RPCs, user lists, sensitive detail with reason | `admin_users` + `is_admin()` |
| Service role | Payments, matching, deletion cleanup | Edge Function secrets |

Admin MFA and a suspend RPC are the main missing privileged controls. Keep authorization in Postgres.
