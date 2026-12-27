begin;

-- Keep the web server scoped to the two settlement RPCs instead of granting
-- it database-wide service-role credentials.
create table public.paper_checkout_config (
  singleton boolean primary key default true check (singleton),
  server_token_hash text not null check (server_token_hash ~ '^[0-9a-f]{64}$')
);
alter table public.paper_checkout_config enable row level security;
revoke all on public.paper_checkout_config from public,anon,authenticated;

create function public.verify_paper_checkout_server(p_token text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_token ~ '^[A-Za-z0-9_-]{43}$', false) and exists (
    select 1 from public.paper_checkout_config c where c.singleton
    and c.server_token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')
  );
$$;
revoke all on function public.verify_paper_checkout_server(text) from public,anon,authenticated;

create table public.paper_orders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  subtotal_cents integer not null check (subtotal_cents between 1 and 2990),
  discount_cents integer not null check (discount_cents >= 0),
  total_cents integer generated always as (subtotal_cents - discount_cents) stored check (total_cents > 0),
  provider_trade_no text unique check (provider_trade_no ~ '^[0-9]{16,64}$'),
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  closed_at timestamptz,
  check (paid_at is null or closed_at is null),
  check ((provider_trade_no is null) = (paid_at is null))
);
create index paper_orders_by_account on public.paper_orders(owner_id, created_at desc);
create table public.paper_order_items (
  request_id uuid not null references public.document_requests(id) on delete restrict,
  order_id uuid not null references public.paper_orders(id) on delete restrict,
  amount_cents integer not null check (amount_cents between 1 and 299),
  released_at timestamptz,
  primary key (order_id,request_id)
);
create unique index paper_order_item_open_once on public.paper_order_items(request_id) where released_at is null;
alter table public.paper_orders enable row level security;
alter table public.paper_order_items enable row level security;
revoke all on public.paper_orders, public.paper_order_items from public, anon, authenticated;

create function public.get_paper_order(p_order_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',o.id,'subtotal_cents',o.subtotal_cents,'discount_cents',o.discount_cents,'total_cents',o.total_cents,
    'created_at',o.created_at,'paid_at',o.paid_at,'closed_at',o.closed_at,
    'items',coalesce((select jsonb_agg(jsonb_build_object(
      'id',r.id,'title',r.title,'amount_cents',i.amount_cents,
      'includes_pdf',i.amount_cents > case when r.translate then 100 else 0 end,
      'includes_word',r.translate
    ) order by r.created_at,r.id)
      from public.paper_order_items i join public.document_requests r on r.id=i.request_id where i.order_id=o.id), '[]'::jsonb)
  ) from public.paper_orders o where o.id=p_order_id and o.owner_id=auth.uid();
$$;

create function public.list_my_paper_orders() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(public.get_paper_order(o.id) order by o.created_at desc), '[]'::jsonb)
  from (select id,created_at from public.paper_orders where owner_id=auth.uid() order by created_at desc limit 100) o;
$$;

-- Only the web server may create an order. It gets the owner from a verified
-- session. All amount, ownership and fulfillment inputs come from locked rows.
create function public.create_paper_order(p_token text,p_owner_id uuid,p_request_ids uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare requested_ids uuid[]; existing_id uuid; existing_ids uuid[]; order_id uuid;
  paper_count integer; subtotal integer; originals integer; original_count integer; savings integer;
begin
  if not public.verify_paper_checkout_server(p_token) then raise insufficient_privilege; end if;
  if p_owner_id is null or not exists(select 1 from auth.users where id=p_owner_id and email_confirmed_at is not null)
    then raise insufficient_privilege; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false)
    then raise exception 'Document service is disabled'; end if;
  if coalesce(cardinality(p_request_ids),0) not between 1 and 10 or array_position(p_request_ids,null) is not null
    then raise exception 'Invalid paper selection'; end if;
  select array_agg(distinct id order by id) into requested_ids from unnest(p_request_ids) id;
  if cardinality(requested_ids) <> cardinality(p_request_ids) then raise exception 'Invalid paper selection'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 57));
  select i.order_id into existing_id from public.paper_order_items i join public.paper_orders o on o.id=i.order_id
    where i.request_id=any(requested_ids) and i.released_at is null and o.owner_id=p_owner_id limit 1;
  if found then
    select array_agg(i.request_id order by i.request_id) into existing_ids from public.paper_order_items i where i.order_id=existing_id;
    if existing_ids=requested_ids then return existing_id; end if;
    raise exception 'A paper already belongs to a checkout';
  end if;

  perform r.id from public.document_requests r where r.id=any(requested_ids) and r.owner_id=p_owner_id order by r.id for update;
  select count(*)::integer, sum(r.amount_cents)::integer,
    coalesce(sum(r.amount_cents - case when r.translate then 100 else 0 end),0)::integer,
    count(*) filter (where r.amount_cents > case when r.translate then 100 else 0 end)::integer
    into paper_count, subtotal, originals, original_count
  from public.document_requests r
  where r.id=any(requested_ids) and r.owner_id=p_owner_id and r.status='ready_awaiting_payment'
    and r.amount_cents>0 and r.amount_cents >= case when r.translate then 100 else 0 end
    and (not r.retrieve_original or exists (
      select 1 from storage.objects d where d.bucket_id='ece-documents' and d.name=r.owner_id::text || '/' || r.id::text || '/original.pdf'))
    and (not r.translate or exists (
      select 1 from storage.objects d where d.bucket_id='ece-documents' and d.name=r.owner_id::text || '/' || r.id::text || '/translation.docx'));
  if paper_count <> cardinality(requested_ids) then raise exception 'Selected papers cannot be checked out'; end if;

  savings := case when original_count>=2 then originals - (originals*9+5)/10 else 0 end;
  insert into public.paper_orders(owner_id,subtotal_cents,discount_cents) values(p_owner_id,subtotal,savings) returning id into order_id;
  insert into public.paper_order_items(request_id,order_id,amount_cents)
  select r.id,order_id,r.amount_cents from public.document_requests r where r.id=any(requested_ids);
  return order_id;
end;
$$;

-- Only the trusted server submits signed, independently queried provider
-- results. The receipt and file authorization commit together.
create function public.fulfill_paper_order(p_token text,p_order_id uuid,p_trade_no text,p_total_cents integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare checkout public.paper_orders%rowtype; updated integer; expected integer;
begin
  if not public.verify_paper_checkout_server(p_token) then raise insufficient_privilege; end if;
  if p_trade_no is null or p_trade_no !~ '^[0-9]{16,64}$' or p_total_cents is null then
    raise exception 'Invalid payment proof';
  end if;
  select * into checkout from public.paper_orders where id=p_order_id for update;
  if not found or p_total_cents <> checkout.total_cents then raise exception 'Payment does not match checkout'; end if;
  if checkout.closed_at is not null then raise exception 'Checkout is closed'; end if;
  if checkout.paid_at is not null then
    if checkout.provider_trade_no <> p_trade_no then raise exception 'Payment is already linked'; end if;
    return true;
  end if;

  select count(*) into expected from public.paper_order_items i where i.order_id=checkout.id;
  update public.document_requests r
  set status='ready',amount_cents=0,updated_at=now()
  from public.paper_order_items i
  where i.order_id=checkout.id and i.request_id=r.id and r.owner_id=checkout.owner_id
    and r.status='ready_awaiting_payment' and r.amount_cents=i.amount_cents
    and (not r.retrieve_original or exists (
      select 1 from storage.objects d where d.bucket_id='ece-documents' and d.name=r.owner_id::text || '/' || r.id::text || '/original.pdf'))
    and (not r.translate or exists (
      select 1 from storage.objects d where d.bucket_id='ece-documents' and d.name=r.owner_id::text || '/' || r.id::text || '/translation.docx'));
  get diagnostics updated = row_count;
  if expected=0 or updated<>expected then raise exception 'Documents are not ready for delivery'; end if;
  update public.paper_orders set provider_trade_no=p_trade_no,paid_at=now() where id=checkout.id;
  return true;
end;
$$;

-- Release these items only after Alipay confirms the old checkout is closed.
create function public.close_paper_order(p_token text,p_order_id uuid,p_total_cents integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare checkout public.paper_orders%rowtype;
begin
  if not public.verify_paper_checkout_server(p_token) then raise insufficient_privilege; end if;
  select * into checkout from public.paper_orders where id=p_order_id for update;
  if not found or p_total_cents is null or p_total_cents <> checkout.total_cents then raise exception 'Payment does not match checkout'; end if;
  if checkout.paid_at is not null or checkout.closed_at is not null then return false; end if;
  update public.paper_orders set closed_at=now() where id=checkout.id;
  update public.paper_order_items set released_at=now() where order_id=checkout.id;
  return true;
end;
$$;

revoke all on function public.get_paper_order(uuid),public.list_my_paper_orders(),public.create_paper_order(text,uuid,uuid[]),public.fulfill_paper_order(text,uuid,text,integer), public.close_paper_order(text,uuid,integer) from public,anon,authenticated;
grant execute on function public.get_paper_order(uuid),public.list_my_paper_orders() to authenticated;
grant execute on function public.create_paper_order(text,uuid,uuid[]),public.fulfill_paper_order(text,uuid,text,integer), public.close_paper_order(text,uuid,integer) to anon;
commit;
