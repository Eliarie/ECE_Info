-- Add translation-only requests without treating a reader's input PDF as a deliverable.
begin;

alter table public.document_requests
  add column retrieve_original boolean not null default true,
  add column use_credit boolean not null default false,
  add column credit_used boolean not null default false,
  add constraint document_request_has_service check (retrieve_original or translate);

create function public.submit_document_request(p_title text, p_doi text, p_source_url text, p_region text, p_translate boolean, p_retrieve_original boolean, p_use_credit boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare account_id uuid := auth.uid(); request_id uuid; signature text; cleaned_title text := btrim(p_title); cleaned_doi text := nullif(btrim(p_doi), ''); cleaned_url text := nullif(btrim(p_source_url), '');
begin
  if account_id is null or not exists(select 1 from auth.users where id = account_id and email_confirmed_at is not null) then raise insufficient_privilege using message = 'Verified sign in required'; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) then raise exception 'Document service is disabled'; end if;
  if cleaned_title is null or length(cleaned_title) not between 3 and 400 or p_region is null or p_region not in ('domestic','international') or p_translate is null or p_retrieve_original is null or p_use_credit is null or not (p_translate or p_retrieve_original) then raise exception 'Invalid document details'; end if;
  if cleaned_doi is not null and (length(cleaned_doi) > 200 or cleaned_doi !~* '^10\.[0-9]{4,9}/[^[:space:]]+$') then raise exception 'Invalid DOI'; end if;
  if cleaned_url is not null and (length(cleaned_url) > 2000 or cleaned_url !~* '^https?://[^[:space:]]+$') then raise exception 'Invalid source URL'; end if;
  signature := md5(lower(coalesce(cleaned_doi, regexp_replace(cleaned_title, '\s+', ' ', 'g'))) || ':' || p_region || ':' || p_translate::text || case when p_retrieve_original then '' else ':translation-only' end);
  perform pg_advisory_xact_lock(hashtextextended(account_id::text, 7));
  select id into request_id from public.document_requests where owner_id = account_id and fingerprint = signature and status <> 'failed';
  if found then
    update public.document_requests set use_credit = p_use_credit and p_retrieve_original
    where id=request_id and status='submitted';
    return request_id;
  end if;
  if (select count(*) from public.document_requests where owner_id = account_id and status in ('submitted','processing','ready_awaiting_payment')) >= 3 then raise exception 'At most 3 pending requests'; end if;
  if (select count(*) from public.document_requests where owner_id = account_id and created_at > now() - interval '1 day') >= 10 then raise exception 'Daily request limit reached'; end if;
  insert into public.document_requests(owner_id,title,doi,source_url,region,translate,retrieve_original,use_credit,fingerprint,amount_cents)
  values(account_id,cleaned_title,cleaned_doi,cleaned_url,p_region,p_translate,p_retrieve_original,p_use_credit and p_retrieve_original,signature,(case when not p_retrieve_original then 0 when p_region = 'domestic' then 99 else 199 end) + (case when p_translate then 100 else 0 end)) returning id into request_id;
  return request_id;
end;
$$;

-- Keep old clients working and preserve the fingerprints of existing requests.
create or replace function public.create_document_request(p_title text, p_doi text default null, p_source_url text default null, p_region text default 'international', p_translate boolean default false) returns uuid
language sql security definer set search_path = '' as $$
  select public.submit_document_request(p_title, p_doi, p_source_url, p_region, p_translate, true, false);
$$;

create or replace function public.document_object_access(p_name text, p_write boolean default false) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) and exists (
    select 1 from public.document_requests r
    where case
      when not r.retrieve_original and p_name = r.owner_id::text || '/' || r.id::text || '/source.pdf'
        then case when p_write then r.owner_id=auth.uid() and r.status='submitted'
          else r.owner_id=auth.uid() or public.is_document_admin() end
      when (r.retrieve_original and p_name = r.owner_id::text || '/' || r.id::text || '/original.pdf')
        or (r.translate and p_name = r.owner_id::text || '/' || r.id::text || '/translation.docx')
        then case when p_write then public.is_document_admin() and r.status='processing'
          else public.is_document_admin() or (r.owner_id=auth.uid() and (
            (r.status='ready' and r.amount_cents=0)
            or (r.status='ready_awaiting_payment' and (r.free_original or r.credit_used) and p_name=r.owner_id::text || '/' || r.id::text || '/original.pdf')
          )) end
      else false end
  );
$$;

-- The existing bucket policies delegate to document_object_access for both
-- restrictive and positive checks, including the applicant's exact input path.
create or replace function public.list_document_requests(p_admin boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_admin and not public.is_document_admin() then raise insufficient_privilege; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'owner_id',r.owner_id,'title',r.title,'doi',r.doi,'source_url',r.source_url,'region',r.region,'translate',r.translate,'retrieve_original',r.retrieve_original,'use_credit',r.use_credit,'credit_used',r.credit_used,'status',r.status,'free_original',r.free_original,'fee_waiver',r.fee_waiver,'amount_cents',r.amount_cents,'note',r.note,'created_at',r.created_at,'updated_at',r.updated_at,
    'source_ready',exists(select 1 from storage.objects o where o.bucket_id='ece-documents' and o.name=r.owner_id::text || '/' || r.id::text || '/source.pdf'),
    'original_ready',exists(select 1 from storage.objects o where o.bucket_id='ece-documents' and o.name=r.owner_id::text || '/' || r.id::text || '/original.pdf'),
    'translation_ready',exists(select 1 from storage.objects o where o.bucket_id='ece-documents' and o.name=r.owner_id::text || '/' || r.id::text || '/translation.docx')) order by r.created_at desc)
    from (select * from public.document_requests where (p_admin and public.is_document_admin()) or owner_id=auth.uid() order by created_at desc limit 100) r), '[]'::jsonb);
end;
$$;

create or replace function public.admin_prepare_document_request(p_request_id uuid,p_free_original boolean default false,p_fee_waiver boolean default false,p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_document_admin() then raise insufficient_privilege; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) then raise exception 'Document service is disabled'; end if;
  if p_free_original is null or p_fee_waiver is null or p_note is null or length(p_note)>1000 then raise exception 'Invalid preparation'; end if;
  if (p_free_original or p_fee_waiver) and length(btrim(p_note))<3 then raise exception 'Free delivery requires a reason'; end if;
  update public.document_requests set status='processing', free_original=p_free_original,fee_waiver=p_fee_waiver,note=btrim(p_note),updated_at=now(),
    amount_cents=case when p_fee_waiver then 0 else (case when not retrieve_original or p_free_original then 0 when region='domestic' then 99 else 199 end) + (case when translate then 100 else 0 end) end
    where id=p_request_id and status in ('submitted','processing','failed')
    and (retrieve_original or not p_free_original)
    and (retrieve_original or source_url is not null or exists (
      select 1 from storage.objects o where o.bucket_id='ece-documents' and o.name=owner_id::text || '/' || p_request_id::text || '/source.pdf'
        and o.metadata->>'mimetype'='application/pdf' and (o.metadata->>'size')::bigint between 1 and 8388608
    ));
  if not found then raise exception 'Request cannot be prepared'; end if;
end;
$$;

create or replace function public.admin_finish_document_request(p_request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.document_requests%rowtype; path text; used_credit boolean := false; confirmed_cents integer;
begin
  if not public.is_document_admin() then raise insufficient_privilege; end if;
  if not coalesce((select paper_service_enabled from public.commerce_settings where singleton),false) then raise exception 'Document service is disabled'; end if;
  select * into r from public.document_requests where id=p_request_id for update;
  if not found then raise exception 'Request is not processing'; end if;
  if r.status in ('ready', 'ready_awaiting_payment') then return; end if;
  if r.status <> 'processing' then raise exception 'Request is not processing'; end if;
  path := r.owner_id::text || '/' || r.id::text || '/';
  if r.retrieve_original and not exists(select 1 from storage.objects where bucket_id='ece-documents' and name=path || 'original.pdf' and metadata->>'mimetype' = 'application/pdf' and (metadata->>'size')::bigint between 1 and 8388608) then raise exception 'Original PDF file must be uploaded first'; end if;
  if not r.retrieve_original and r.source_url is null and not exists (
    select 1 from storage.objects where bucket_id='ece-documents' and name=path || 'source.pdf'
      and metadata->>'mimetype'='application/pdf' and (metadata->>'size')::bigint between 1 and 8388608
  ) then raise exception 'Source PDF or source URL required'; end if;
  if r.translate and not exists(select 1 from storage.objects where bucket_id='ece-documents' and name=path || 'translation.docx' and metadata->>'mimetype'='application/vnd.openxmlformats-officedocument.wordprocessingml.document' and (metadata->>'size')::bigint between 1 and 8388608) then raise exception 'Editable Chinese Word must be uploaded first'; end if;
  confirmed_cents := r.amount_cents;
  if r.use_credit and r.retrieve_original and not r.free_original and not r.fee_waiver then
    update public.account_memberships
    set domestic_credits = domestic_credits - case when r.region='domestic' then 1 else 0 end,
        international_credits = international_credits - case when r.region='international' then 1 else 0 end
    where user_id=r.owner_id and case when r.region='domestic' then domestic_credits > 0 else international_credits > 0 end;
    used_credit := found;
    if used_credit then
      confirmed_cents := confirmed_cents - case when r.region='domestic' then 99 else 199 end;
      insert into public.membership_events(event_key,user_id,kind,details)
      values('paper_delivery:' || r.id::text,r.owner_id,'paper_delivery',jsonb_build_object('request_id',r.id,'region',r.region));
    end if;
  end if;
  update public.document_requests
  set status=case when confirmed_cents=0 then 'ready' else 'ready_awaiting_payment' end,
      amount_cents=confirmed_cents,credit_used=used_credit,updated_at=now()
  where id=r.id;
end;
$$;

revoke all on function public.submit_document_request(text,text,text,text,boolean,boolean,boolean) from public, anon, authenticated;
grant execute on function public.submit_document_request(text,text,text,text,boolean,boolean,boolean) to authenticated;
commit;
