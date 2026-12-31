# Data privacy

Contact columns are withheld from direct SELECT. Reveal is `get_unlocked_contacts` after pair + paid unlock + current consent + no block.

Owner rule: no user-authored free text visible to any other user. Today `MatchDetail.jsx` shows partner `bio` from `profiles_public`. Smallest close: drop `bio` and `profile_prompts` from partner-visible reads.

Account deletion is two-phase (`request-account-deletion`). Data export is not implemented. Terms checkbox is not persisted.

Retention: see [DATA_RETENTION.md](DATA_RETENTION.md). Proposed periods need owner confirmation. No age-based deletion job exists in code.
