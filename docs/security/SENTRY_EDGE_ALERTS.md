# Sentry alerts for Edge Functions

The Edge Functions can send exceptions to Sentry when the function secret `SENTRY_DSN` is set. This document does not set that secret.

## Enable the secret

In the Supabase dashboard, open Edge Function secrets and add `SENTRY_DSN` with the project DSN. Redeploy is not required for a secret change, but the functions that call the reporter must already be the versions that include `supabase/functions/_shared/sentry.ts`.

The reporter sends only the function name and a short error message. It does not send request bodies, tokens, or user ids.

## Email alerts

In Sentry:

1. Open Alerts and create an issue alert for the MingleMate project.
2. Set the condition to "A new issue is created" or "The issue changes state from resolved to unresolved".
3. Add the action "Send a notification via email" to the owner.
4. Save the rule and send a test notification.

Until that rule exists, events are stored in Sentry and no email is sent.
