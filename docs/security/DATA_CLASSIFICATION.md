# Data classification

Updated 2026-12-31 for the relationship visibility rules now on `main`.

| Class | Examples | Who may read |
| --- | --- | --- |
| Public marketing | Landing copy, campus names | Anyone |
| Discover card | First name, age, facial photo | The viewer's current Discover five |
| Connection profile | First name, age, facial and full-body photo, bio, prompts, interests, campus name, residence type | An established connection, unless either person blocked the other |
| Owner profile | Phone, WhatsApp, email, social handles | The owner. A connection sees contact details only through the paid unlock RPC |
| Confidential | Questionnaire answers, payment intents, admin audit | Owner, paired partner where the product allows, or an authorised admin |
| Secrets | Service role, M-Pesa, IntaSend, OneSignal REST | Server environment only |

`profiles_public` is no longer a blanket read of other users. Profile reads for another person go through `get_profile_for_viewer`.
