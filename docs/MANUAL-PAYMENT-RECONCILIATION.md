# Manual payment reconciliation

How an unresolved M-Pesa payment is found, investigated and cleared - by a
person, with a written record.

This is deliberately a procedure and not a job. The production project does not
have `payment_ops_tick()`, `expire_stale_payment_intents()`,
`raise_payment_anomaly_alerts()`, `dispatch_ops_alerts()`,
`payment_intent_anomalies` or `ops_alerts`, so nothing expires a row for you and
nothing pages you. What the database does instead is refuse to bury the fact:

* a purchase stays **locked** while one of its payments is unresolved, so the same
  purchase cannot be charged twice (`D2`);
* a callback that arrives after the local window still **settles** the payment
  (`D1`), so a slow network is not a lost sale;
* a second genuine collection is **recorded and flagged**, never refunded
  automatically (`D3`);
* anything that could not be decided is **listed** in
  `public.payment_review_queue` and carries the reason in its own column.

## 1. Who may do this

Exactly one way: **the project owner running the SQL in the Supabase SQL editor**,
or a caller holding the service role. Nothing else. The function
`public.release_unresolved_payment_intent(uuid, text, text)` has `EXECUTE`
revoked from `anon`, `authenticated` and `public`, and granted to `service_role`
only, so a signed-in user attempting it is refused by the database with
`permission denied for function release_unresolved_payment_intent`.

There is no operator parameter to pass, and no identity branch inside the
function: it does not read the caller's session at all. It therefore **cannot
record a person**, and always writes `unresolved_released_by = null` with
`unresolved_released_by_role = 'service_context'`.

Because the database has no person identity to record, **the evidence text must
name the operator**: begin it with `Operator: <name>.` - the example in section 5
does. An evidence string that does not identify who did this should be rejected
in review, since nothing else will.

## 2. Find what needs attention

```sql
select intent_id, purchase_key, status, submission_state, purpose,
       verification_state, verification_result_desc,
       refund_review_required, refund_review_reason,
       receipts_awaiting_review, attribution_error,
       unresolved_released_at, unresolved_release_previous_status,
       created_at, expires_at
  from public.payment_review_queue
 order by created_at;
```

The view is read-only and carries one row per payment that needs a human. Read
`review_reason` first, then the rest of the row.

**Known limitation - read `created_at` before acting.** `payment_review_queue`
lists every unresolved intent, including one created seconds ago and one whose
callback is still in flight. A row is not evidence that a payment is stuck; it is
evidence that a payment is not finished. Always read `created_at` and `expires_at`
first, and do nothing about a row that is younger than the request window plus a
few minutes.

## 3. Investigate - money first, error second

For an intent whose submission never resolved (`submission_state = 'ambiguous'`),
the question is **not** "what did the API say", it is **"was the customer
charged"**. In this order:

1. **The M-Pesa statement** for the paying number
   (`payment_intents.phone`), for the window
   `created_at ... created_at + interval '30 minutes'` plus a margin. This is the
   authority. Nothing in this repository outranks it.
2. **The Daraja transaction-status answer already on the row**
   (`verification_state`, `verification_result_code`,
   `verification_result_desc`, `verification_checked_at`). It is corroboration,
   never a gate: an unfamiliar code, a "not found", a failed query or an
   unreadable reply all mean *unknown* here, not *did not happen*.
3. **Any callback that arrived later** (`settled_at`, `late_callback_at`,
   `mpesa_transaction_id`, and the rows in `payment_receipts`). A genuine late
   callback settles the intent by itself. If you see one, stop: there is nothing
   to release.
4. **What the buyer sees**  - 
   `select * from public.my_payment_status('force_connect', '<recipient-uuid>');`
   run as that buyer. It must keep saying the payment is being confirmed. It must
   never say "failed" for an unresolved intent.

## 4. Decide

| Evidence | Action |
| --- | --- |
| Statement shows the debit; the entitlement is missing | Re-apply the entitlement, not a release: redeliver the callback, or ask an engineer to run the unlock RPC. The intent should become `succeeded`. |
| Statement shows no debit; no callback; the request window has passed | **Release** the intent (section 5). |
| Statement unavailable, or the window has not passed | **Do nothing.** The purchase stays locked by design (`D2`). Re-check later. |
| Two debits for one purchase, one entitlement | Release nothing. Both payments are already recorded and flagged (`refund_review_required`). Refund the extra one through M-Pesa by hand. |

## 5. Release

```sql
select public.release_unresolved_payment_intent(
  '<intent-uuid>',
  'No M-Pesa debit for 254712345678 between 14:02 and 14:40 on 2026-12-08; no callback received.',
  'Operator: Jane Ops. M-Pesa statement 2026-12-08 14:02-14:40 (no entry); payment_review_queue verification_state=unknown; phone log shows no STK prompt accepted.'
);
```

Both strings are mandatory and are stored verbatim in `status_reason` and
`unresolved_release_evidence`. The evidence string **must begin with
`Operator: <name>.`** - the database records no person, so this is the only place
the name can live. It must then say **what you looked at and what it said**;
"looks abandoned" is not evidence and should be sent back.

What the call does, atomically:

* locks the row (`select ... for update`);
* refuses a missing intent id, an empty reason or an empty evidence string;
* refuses any row that is not `pending`, `submitted` or `expired` - and a
  `succeeded` payment is refused with
  `a succeeded payment cannot be released`;
* writes `status = 'failed'`, the reason, the evidence, `unresolved_released_at`,
  `unresolved_release_previous_status`, `unresolved_released_by = null`,
  `unresolved_released_by_role = 'service_context'` and `settled_at`.

Because it moves the row out of the unresolved set, the buyer can start the
purchase again - which is the point. It is **not** a lock against a late
callback: if the provider settles the payment afterwards, the callback still
settles it (`D1`), the entitlement is still granted, and the row records that it
was paid late.

## 6. What it never does

* No refund is issued, anywhere, by any code path. Refunds are manual, through
  M-Pesa.
* No entitlement is created or removed.
* No price, purchase definition or entitlement rule is changed.
* No row is deleted, and no existing evidence column is overwritten - a second
  receipt goes into `public.payment_receipts` beside the first.

## 7. Known limitations

1. **`payment_receipts` is a side ledger.** If its insert fails, the settlement
   and the refund flag on `payment_intents` are still written correctly - the
   payment is not lost and the entitlement is still granted - but that one
   receipt row is missing. A redelivered callback retries the insert, because
   the unique receipt number makes the write idempotent. Read the receipts as
   evidence, not as the record of whether a payment happened.
2. **Two intents for one purchase can both be attributed as the creator.** While
   a purchase is unresolved, a replacement intent cannot be created, so in
   normal operation the second intent only exists after a manual release. If
   both are then genuinely paid, each can record `entitlement_state = 'created'`
   because each was the first to see the entitlement it created. Two receipts
   remain, both are retained, and the second collection is still flagged for
   manual review.
3. **A failed checkout-id write after an acknowledgement.** If Daraja accepts the
   STK push but the local write of `checkout_request_id` fails, the intent is
   still marked `acknowledged` without the id. The callback still settles it, by
   intent id (the callback URL carries one), so the missing id costs operator
   convenience in the transaction-status view - not the payment.
4. **A callback that matches no intent is acknowledged with HTTP 200 and logged**
   ('Callback without a usable intent', with the checkout id and receipt);
   nothing is stored, because the callback URL is public and storing it would let
   anyone grow the table. Search the payment-callback function logs when a buyer
   reports a payment that never settled.

## 8. Verifying the tooling locally

```powershell
node scripts/test-wp2-payment-callback.mjs   # group 29: evidence, refusal, privileges, concurrency
node scripts/verify-wp2-payment-schema.mjs   # service-context only, GRANT is the boundary
```

These run the real migration SQL against an in-memory Postgres. They do **not**
prove the behaviour of the live project, which can only be checked by applying
the migrations and repeating sections 3 to 5 once on a test purchase.
