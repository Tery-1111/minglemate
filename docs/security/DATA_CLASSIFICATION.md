# Data classification

| Class | Examples | Who may read |
|---|---|---|
| Public marketing | Landing copy, campus names | Anyone |
| Member profile | Name, age, photos, interests | Authenticated users the product allows (Discover / match) |
| User free text | `bio`, `profile_prompts`, report `reason` | Owner and admins. Other users must not see bio/prompts (owner rule). Report text is admin-only. |
| Confidential | Phone, WhatsApp, email, socials | Owner; buyer after paid Connect + consent |
| Highly sensitive | Questionnaire answers, payment intents, admin audit | Owner / partner where policy allows; payments service-role only |
| Secrets | Service role, M-Pesa, IntaSend, OneSignal REST | Server env only |

`profiles_public` currently includes `bio`. That conflicts with the free-text rule; see the audit.
