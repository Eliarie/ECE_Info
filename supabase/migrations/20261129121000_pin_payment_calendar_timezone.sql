-- Apply calendar-month arithmetic in UTC+8, including local month-end.
begin;
create or replace function public.review_membership_payment(p_request_id uuid,p_approve boolean,p_verified_reference text default '',p_received_cents integer default 0,p_paid_at timestamptz default null,p_note text default '') returns void
language plpgsql security definer set search_path='' as $$
declare payment public.membership_payment_requests%rowtype; previous_end timestamptz; new_end timestamptz;
begin
  if not public.is_membership_payment_admin() then raise insufficient_privilege; end if;
  if p_approve is null or p_note is null or char_length(p_note)>500 then raise exception 'Invalid review'; end if;
  select * into payment from public.membership_payment_requests where id=p_request_id for update;
  if not found then raise exception 'Payment request not found'; end if;
  if payment.status='approved' and p_approve and payment.verified_reference=btrim(p_verified_reference) and payment.amount_cents=p_received_cents then return; end if;
  if payment.status<>'submitted' then raise exception 'Payment must be submitted before review'; end if;
  if not p_approve then
    if char_length(btrim(p_note))<3 then raise exception 'Rejection reason required'; end if;
    update public.membership_payment_requests set status='rejected',note=btrim(p_note),reviewed_at=now(),reviewed_by=auth.uid() where id=p_request_id;
    return;
  end if;
  if p_verified_reference is null or btrim(p_verified_reference)!~'^[A-Za-z0-9_-]{6,80}$' or p_received_cents is null or p_received_cents<>payment.amount_cents then
    raise exception 'Actual transaction and exact received amount required'; end if;
  if p_paid_at is null or p_paid_at>now()+interval '5 minutes' or p_paid_at<payment.created_at-interval '1 day' then raise exception 'Actual payment time required'; end if;
  if not exists(select 1 from public.commerce_settings where singleton and enabled) then raise exception 'Membership disabled'; end if;
  insert into public.account_memberships(user_id) values(payment.owner_id) on conflict(user_id) do nothing;
  perform 1 from public.account_memberships where user_id=payment.owner_id for update;
  select greatest(weekly_expires_at,topic_expires_at,trial_expires_at) into previous_end from public.account_memberships where user_id=payment.owner_id;
  -- Calendar months are measured in the published business timezone, including
  -- month-end clamping, rather than the database session's timezone.
  new_end:=((greatest(now(),previous_end) at time zone 'Asia/Taipei')+interval '1 month') at time zone 'Asia/Taipei';
  if payment.plan='topic' then
    update public.account_memberships set topic_expires_at=new_end where user_id=payment.owner_id;
  else
    update public.account_memberships set weekly_expires_at=new_end where user_id=payment.owner_id;
  end if;
  if not found then raise exception 'Membership fulfillment failed'; end if;
  -- All writes commit together. A ledger match alone cannot mark the order
  -- delivered; any entitlement/event failure rolls this approval back as well.
  -- The provider transaction uniqueness check also rolls back the grant on replay.
  update public.membership_payment_requests set status='approved',verified_reference=btrim(p_verified_reference),note=btrim(p_note),reviewed_at=now(),reviewed_by=auth.uid(),
    paid_at=p_paid_at,previous_expires_at=previous_end,benefit_starts_at=now(),benefit_ends_at=new_end,fulfilled_at=now() where id=p_request_id;
  insert into public.membership_events(event_key,user_id,kind,details) values('payment:'||payment.id::text,payment.owner_id,'membership_purchase',
    jsonb_build_object('request_id',payment.id,'plan',payment.plan,'amount_cents',payment.amount_cents,'channel',payment.channel,
      'previous_expires_at',previous_end,'expires_at',new_end,'reviewer',auth.uid()));
  perform public.reward_first_paid_membership_referral(payment.owner_id);
end;
$$;
notify pgrst,'reload schema';
commit;
