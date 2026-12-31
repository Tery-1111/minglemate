# Access token expiry

Owner-approved 2026-12-31. This is a dashboard change. It is not applied by this document.

The Supabase Auth access token expiry will be lowered from 3600 seconds to 900 seconds. After that change, a signed-out or revoked access token stops being accepted within 15 minutes. The refresh token is still revoked immediately on sign-out; the shorter expiry only limits how long an already issued access token remains usable.

## Frontend refresh

`src/supabaseClient.js` calls `createClient` with the library defaults. `@supabase/supabase-js` enables `autoRefreshToken` by default, and the client refreshes the access token before it expires. A 900 second expiry is covered by that refresh. No frontend change is required for the shorter expiry.

## What was checked

These `3600` values are not the access token lifetime:

- `src/pages/Photos.jsx` sets storage `cacheControl: '3600'`, which is the cache lifetime of an uploaded object.
- `src/lib/photoUrls.js` sets `TTL_SECONDS = 3600`, which is the lifetime of a signed photo link.

No frontend code assumes a one-hour access token. Edge Functions that create a client with `autoRefreshToken: false` do so because they do not hold a user session.
