-- Staging/fresh copy of supabase/sql/production/20261231240000_production_admin_phase4_payments.sql
-- Idempotent. Production itself is maintained by supabase/sql/production/.

-- PRODUCTION: admin phase 4 payments and reconciliation.
-- Apply AFTER 20261231230000_production_admin_phase3_dashboard.sql.
-- Re-runnable. Never returns callback_key. Support is read-only.
-- STATUS: NOT APPLIED. Production is hand-applied.
-- Matching copy: supabase/migrations/20261231240000_admin_phase4_payments.sql
--
-- ROLLBACK (commented):
-- /*
-- drop function if exists public.admin_payments_list(text, text, integer, integer);
-- drop function if exists public.admin_payment_receipts_list(uuid, integer, integer);
-- drop function if exists public.admin_payment_review_list(integer, integer);
-- drop function if exists public.admin_entitlement_history(uuid);
-- drop function if exists public.admin_reconcile_payment(uuid, text, text);
-- */

create or replace function public.admin_payments_list(
  p_q text default null,
  p_status text default 'all',
  p_limit integer default 25,
  p_offset integer default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('payments.read');
  return json_build_object(
    'total', (
      select count(*)
      from public.payment_intents pi
      left join public.users u on u.id = pi.user_id
      where (coalesce(p_status, 'all') = 'all' or pi.status = p_status)
        and (
          p_q is null or p_q = ''
          or pi.mpesa_transaction_id ilike '%' || p_q || '%'
          or pi.id::text ilike '%' || p_q || '%'
          or u.full_name ilike '%' || p_q || '%'
          or u.email ilike '%' || p_q || '%'
        )
    ),
    'rows', (
      select coalesce(json_agg(row_to_json(t)), '[]'::json)
      from (
        select
          pi.id, pi.user_id, u.full_name as user_name, pi.purpose, pi.amount,
          pi.status, pi.created_at, pi.mpesa_transaction_id, pi.checkout_request_id,
          pi.unlock_state, pi.entitlement_state, pi.refund_review_required,
          pi.verification_state, pi.paid_at, pi.settled_at
        from public.payment_intents pi
        left join public.users u on u.id = pi.user_id
        where (coalesce(p_status, 'all') = 'all' or pi.status = p_status)
          and (
            p_q is null or p_q = ''
            or pi.mpesa_transaction_id ilike '%' || p_q || '%'
            or pi.id::text ilike '%' || p_q || '%'
            or u.full_name ilike '%' || p_q || '%'
            or u.email ilike '%' || p_q || '%'
          )
        order by pi.created_at desc
        limit least(coalesce(p_limit, 25), 100)
        offset greatest(coalesce(p_offset, 0), 0)
      ) t
    )
  );
end;
$$;

create or replace function public.admin_payment_receipts_list(
  p_intent_id uuid default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('payments.read');
  return json_build_object(
    'total', (
      select count(*) from public.payment_receipts pr
      where p_intent_id is null or pr.payment_intent_id = p_intent_id
    ),
    'rows', (
      select coalesce(json_agg(row_to_json(t)), '[]'::json)
      from (
        select pr.id, pr.payment_intent_id, pr.receipt_number, pr.classification,
               pr.review_required, pr.received_at
        from public.payment_receipts pr
        where p_intent_id is null or pr.payment_intent_id = p_intent_id
        order by pr.received_at desc
        limit least(coalesce(p_limit, 25), 100)
        offset greatest(coalesce(p_offset, 0), 0)
      ) t
    )
  );
end;
$$;

create or replace function public.admin_payment_review_list(
  p_limit integer default 25,
  p_offset integer default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('payments.read');
  return json_build_object(
    'total', (select count(*) from public.payment_review_queue),
    'rows', (
      select coalesce(json_agg(row_to_json(t)), '[]'::json)
      from (
        select
          q.intent_id, q.buyer_id, q.purpose, q.status, q.amount,
          q.mpesa_transaction_id, q.entitlement_state, q.refund_review_required,
          q.unlock_state, q.verification_state, q.review_reason, q.review_urgency,
          q.created_at, q.receipt_count
        from public.payment_review_queue q
        order by q.created_at desc
        limit least(coalesce(p_limit, 25), 100)
        offset greatest(coalesce(p_offset, 0), 0)
      ) t
    )
  );
end;
$$;

create or replace function public.admin_entitlement_history(p_user_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.admin_require_permission('payments.read');
  return json_build_object(
    'user', (
      select json_build_object(
        'id', u.id,
        'full_name', u.full_name,
        'section2_unlocked', u.section2_unlocked,
        'section2_free_expires_at', u.section2_free_expires_at
      )
      from public.users u
      where u.id = p_user_id
    ),
    'intents', (
      select coalesce(json_agg(row_to_json(t) order by t.created_at desc), '[]'::json)
      from (
        select pi.id, pi.purpose, pi.amount, pi.status, pi.unlock_state,
               pi.entitlement_state, pi.created_at, pi.paid_at
        from public.payment_intents pi
        where pi.user_id = p_user_id
        order by pi.created_at desc
        limit 50
      ) t
    )
  );
end;
$$;

create or replace function public.admin_reconcile_payment(
  p_intent_id uuid,
  p_action text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before jsonb;
  v_after jsonb;
begin
  perform public.admin_require_permission('payments.read');
  if public.admin_jwt_role() is distinct from 'service_role'
     and public.admin_current_role() is distinct from 'super_admin' then
    raise exception 'Forbidden' using errcode = 'insufficient_privilege';
  end if;
  perform public.admin_rate_limit('payment_reconcile', 20);
  if p_reason is null or length(trim(p_reason)) < 3 then
    raise exception 'A reconcile reason is required';
  end if;
  if p_action is distinct from 'clear_refund_review' then
    raise exception 'Unknown reconcile action';
  end if;

  select jsonb_build_object(
    'refund_review_required', refund_review_required,
    'refund_review_reason', refund_review_reason,
    'status', status
  ) into v_before
  from public.payment_intents
  where id = p_intent_id;

  if v_before is null then
    raise exception 'Payment intent not found';
  end if;

  update public.payment_intents
  set refund_review_required = false
  where id = p_intent_id;

  select jsonb_build_object(
    'refund_review_required', refund_review_required,
    'refund_review_reason', refund_review_reason,
    'status', status
  ) into v_after
  from public.payment_intents
  where id = p_intent_id;

  perform public.admin_write_audit(
    'payment.reconcile', 'payment_intent', p_intent_id::text, null,
    v_before, v_after, trim(p_reason), 'success'
  );
end;
$$;

revoke all on function public.admin_payments_list(text, text, integer, integer) from public, anon;
revoke all on function public.admin_payment_receipts_list(uuid, integer, integer) from public, anon;
revoke all on function public.admin_payment_review_list(integer, integer) from public, anon;
revoke all on function public.admin_entitlement_history(uuid) from public, anon;
revoke all on function public.admin_reconcile_payment(uuid, text, text) from public, anon;

grant execute on function public.admin_payments_list(text, text, integer, integer) to authenticated, service_role;
grant execute on function public.admin_payment_receipts_list(uuid, integer, integer) to authenticated, service_role;
grant execute on function public.admin_payment_review_list(integer, integer) to authenticated, service_role;
grant execute on function public.admin_entitlement_history(uuid) to authenticated, service_role;
grant execute on function public.admin_reconcile_payment(uuid, text, text) to authenticated, service_role;
