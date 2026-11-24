-- Actual account requests and private file delivery; payment remains disconnected.
begin;
create table public.document_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table public.document_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (length(title) between 3 and 400),
  doi text check (doi is null or length(doi) <= 200),
  source_url text check (source_url is null or length(source_url) <= 2000),
  region text not null check (region in ('domestic', 'international')),
  translate boolean not null default false,
  fingerprint text not null,
  status text not null default 'submitted' check (status in ('submitted','processing','ready_awaiting_payment','ready','failed')),
  free_original boolean not null default false,
  fee_waiver boolean not null default false,
  amount_cents integer not null default 0 check (amount_cents between 0 and 299),
  note text not null default '' check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'ready' or amount_cents = 0)
);
create unique index document_request_deduplicate on public.document_requests(owner_id, fingerprint) where status <> 'failed';
create index document_request_owner on public.document_requests(owner_id, created_at desc);
alter table public.document_admins enable row level security;
alter table public.document_requests enable row level security;
revoke all on public.document_admins, public.document_requests from public, anon, authenticated;

create function public.is_document_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists(select 1 from public.document_admins where user_id = auth.uid());
$$;

create function public.get_document_service_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('enabled',coalesce((select paper_service_enabled from public.commerce_settings where singleton),false),'payment_connected',false);
$$;

create function public.create_document_request(p_title text, p_doi text default null, p_source_url text default null, p_region text default 'international', p_translate boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := auth.uid(); request_id uuid; signature text; cleaned_title text := btrim(p_title); cleaned_doi text := nullif(btrim(p_doi), ''); cleaned_url text := nullif(btrim(p_source_url), '');
begin
  if account_id is null or not exists(select 1 from auth.users where id = account_id and email_confirmed_at is not null) then raise insufficient_privilege using message = 'Verified sign in required'; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) then raise exception 'Document service is disabled'; end if;
  if cleaned_title is null or length(cleaned_title) not between 3 and 400 or p_region is null or p_region not in ('domestic','international') or p_translate is null then raise exception 'Invalid document details'; end if;
  if cleaned_doi is not null and (length(cleaned_doi) > 200 or cleaned_doi !~* '^10\.[0-9]{4,9}/[^[:space:]]+$') then raise exception 'Invalid DOI'; end if;
  if cleaned_url is not null and (length(cleaned_url) > 2000 or cleaned_url !~* '^https?://[^[:space:]]+$') then raise exception 'Invalid source URL'; end if;
  signature := md5(lower(coalesce(cleaned_doi, regexp_replace(cleaned_title, '\s+', ' ', 'g'))) || ':' || p_region || ':' || p_translate::text);
  perform pg_advisory_xact_lock(hashtextextended(account_id::text, 7));
  select id into request_id from public.document_requests where owner_id = account_id and fingerprint = signature and status <> 'failed';
  if found then return request_id; end if;
  if (select count(*) from public.document_requests where owner_id = account_id and status in ('submitted','processing','ready_awaiting_payment')) >= 3 then raise exception 'At most 3 pending requests'; end if;
  if (select count(*) from public.document_requests where owner_id = account_id and created_at > now() - interval '1 day') >= 10 then raise exception 'Daily request limit reached'; end if;
  insert into public.document_requests(owner_id,title,doi,source_url,region,translate,fingerprint,amount_cents)
  values(account_id,cleaned_title,cleaned_doi,cleaned_url,p_region,p_translate,signature,(case when p_region = 'domestic' then 99 else 199 end) + (case when p_translate then 100 else 0 end)) returning id into request_id;
  return request_id;
end;
$$;

-- Exact known paths only. Reading metadata here does not grant storage access.
create function public.document_object_access(p_name text, p_write boolean default false) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) and exists (
    select 1 from public.document_requests r
    where p_name in (r.owner_id::text || '/' || r.id::text || '/original.pdf',
      case when r.translate then r.owner_id::text || '/' || r.id::text || '/translation.docx' end)
      and case when p_write then public.is_document_admin() and r.status = 'processing'
        else public.is_document_admin() or (r.owner_id = auth.uid() and ((r.status = 'ready' and r.amount_cents = 0) or (r.status = 'ready_awaiting_payment' and r.free_original and p_name = r.owner_id::text || '/' || r.id::text || '/original.pdf'))) end
  );
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('ece-documents','ece-documents',false,8388608,array['application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
-- Restrictive guards prevent existing permissive policies from bypassing this bucket.
create policy document_private_guard_read on storage.objects as restrictive for select to public using (bucket_id <> 'ece-documents' or public.document_object_access(name,false));
create policy document_private_guard_insert on storage.objects as restrictive for insert to public with check (bucket_id <> 'ece-documents' or public.document_object_access(name,true));
create policy document_private_guard_update on storage.objects as restrictive for update to public using (bucket_id <> 'ece-documents' or public.document_object_access(name,true)) with check (bucket_id <> 'ece-documents' or public.document_object_access(name,true));
create policy document_private_guard_delete on storage.objects as restrictive for delete to public using (bucket_id <> 'ece-documents' or public.document_object_access(name,true));
create policy document_private_read on storage.objects for select to authenticated using (bucket_id = 'ece-documents' and public.document_object_access(name,false));
create policy document_admin_insert on storage.objects for insert to authenticated with check (bucket_id = 'ece-documents' and public.document_object_access(name,true));
create policy document_admin_update on storage.objects for update to authenticated using (bucket_id = 'ece-documents' and public.document_object_access(name,true)) with check (bucket_id = 'ece-documents' and public.document_object_access(name,true));
create policy document_admin_delete on storage.objects for delete to authenticated using (bucket_id = 'ece-documents' and public.document_object_access(name,true));

create function public.list_document_requests(p_admin boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_admin and not public.is_document_admin() then raise insufficient_privilege; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'owner_id',r.owner_id,'title',r.title,'doi',r.doi,'source_url',r.source_url,'region',r.region,'translate',r.translate,'status',r.status,'free_original',r.free_original,'fee_waiver',r.fee_waiver,'amount_cents',r.amount_cents,'note',r.note,'created_at',r.created_at,
    'original_ready',exists(select 1 from storage.objects o where o.bucket_id='ece-documents' and o.name=r.owner_id::text || '/' || r.id::text || '/original.pdf'),
    'translation_ready',exists(select 1 from storage.objects o where o.bucket_id='ece-documents' and o.name=r.owner_id::text || '/' || r.id::text || '/translation.docx')) order by r.created_at desc)
    from (select * from public.document_requests where (p_admin and public.is_document_admin()) or owner_id=auth.uid() order by created_at desc limit 100) r), '[]'::jsonb);
end;
$$;

create function public.admin_prepare_document_request(p_request_id uuid,p_free_original boolean default false,p_fee_waiver boolean default false,p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_document_admin() then raise insufficient_privilege; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) then raise exception 'Document service is disabled'; end if;
  if p_free_original is null or p_fee_waiver is null or p_note is null or length(p_note)>1000 then raise exception 'Invalid preparation'; end if;
  if (p_free_original or p_fee_waiver) and length(btrim(p_note))<3 then raise exception 'Free delivery requires a reason'; end if;
  update public.document_requests set status='processing', free_original=p_free_original,fee_waiver=p_fee_waiver,note=btrim(p_note),updated_at=now(),
    amount_cents=case when p_fee_waiver then 0 else (case when p_free_original then 0 when region='domestic' then 99 else 199 end) + (case when translate then 100 else 0 end) end
    where id=p_request_id and status in ('submitted','processing','failed');
  if not found then raise exception 'Request cannot be prepared'; end if;
end;
$$;

create function public.admin_finish_document_request(p_request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.document_requests%rowtype; path text;
begin
  if not public.is_document_admin() then raise insufficient_privilege; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) then raise exception 'Document service is disabled'; end if;
  select * into r from public.document_requests where id=p_request_id for update;
  if not found or r.status <> 'processing' then raise exception 'Request is not processing'; end if;
  path := r.owner_id::text || '/' || r.id::text || '/';
  if not exists(select 1 from storage.objects where bucket_id='ece-documents' and name=path || 'original.pdf' and metadata->>'mimetype' = 'application/pdf' and (metadata->>'size')::bigint between 1 and 8388608) then raise exception 'Original PDF file must be uploaded first'; end if;
  if r.translate and not exists(select 1 from storage.objects where bucket_id='ece-documents' and name=path || 'translation.docx' and metadata->>'mimetype'='application/vnd.openxmlformats-officedocument.wordprocessingml.document' and (metadata->>'size')::bigint between 1 and 8388608) then raise exception 'Editable Chinese Word must be uploaded first'; end if;
  update public.document_requests set status=case when amount_cents=0 then 'ready' else 'ready_awaiting_payment' end,updated_at=now() where id=r.id;
end;
$$;

create function public.admin_fail_document_request(p_request_id uuid,p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_document_admin() then raise insufficient_privilege; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) then raise exception 'Document service is disabled'; end if;
  if p_note is null or length(btrim(p_note)) not between 3 and 1000 then raise exception 'Failure reason required'; end if;
  update public.document_requests set status='failed',note=btrim(p_note),updated_at=now() where id=p_request_id and status in ('submitted','processing');
  if not found then raise exception 'Request cannot be failed'; end if;
end;
$$;

revoke all on function public.get_document_service_status(), public.is_document_admin(), public.create_document_request(text,text,text,text,boolean), public.document_object_access(text,boolean), public.list_document_requests(boolean), public.admin_prepare_document_request(uuid,boolean,boolean,text), public.admin_finish_document_request(uuid), public.admin_fail_document_request(uuid,text) from public, anon, authenticated;
grant execute on function public.document_object_access(text,boolean) to anon, authenticated;
grant execute on function public.get_document_service_status(), public.is_document_admin(), public.create_document_request(text,text,text,text,boolean), public.list_document_requests(boolean), public.admin_prepare_document_request(uuid,boolean,boolean,text), public.admin_finish_document_request(uuid), public.admin_fail_document_request(uuid,text) to authenticated;
commit;
