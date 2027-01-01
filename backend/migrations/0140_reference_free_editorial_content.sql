-- Remove lesson references from editorial eligibility, quality checks, and legacy draft storage.
begin;

create or replace function public.edge_api_editorial_quality_valid(p_quality jsonb)
returns boolean
language sql immutable
set search_path = ''
as $$
  select jsonb_typeof(p_quality)='object'
    and (select count(*) from jsonb_object_keys(p_quality - 'references_checked'))=8
    and (not (p_quality ? 'references_checked') or jsonb_typeof(p_quality->'references_checked')='boolean')
    and p_quality->'factual_accuracy'='true'::jsonb
    and p_quality->'usefulness'='true'::jsonb
    and p_quality->'clarity'='true'::jsonb
    and p_quality->'topic_subtopic_accuracy'='true'::jsonb
    and p_quality->'example_quality'='true'::jsonb
    and p_quality->'flashcard_quality'='true'::jsonb
    and p_quality->'mcq_quality'='true'::jsonb
    and p_quality->>'sensitive_topic_handling' in ('not_applicable','reviewed')
$$;

create or replace function public.edge_api_editorial_legacy_eligibility(
  p_user_id uuid, p_session_id uuid, p_aal text,
  p_topic_id uuid, p_configured boolean
)
returns jsonb
language plpgsql stable
set search_path = ''
as $$
declare
  v_actor jsonb;
  v_count bigint;
  v_active_batch uuid;
begin
  v_actor := public.edge_api_editorial_authorize(
    p_user_id,p_session_id,p_aal,'request_generation');
  if v_actor ? 'error' then return v_actor; end if;
  if not exists(select 1 from public.topics where id=p_topic_id and is_active) then
    return jsonb_build_object('error','active_topic_not_found');
  end if;
  select count(*) into v_count
    from public.concepts c join public.subtopics s on s.id=c.subtopic_id
   where c.topic_id=p_topic_id and c.status='published' and s.is_active
     and (not exists(select 1 from public.editorial_publications p
            where p.concept_id=c.id and p.content_version=c.content_version)
       or length(btrim(coalesce(c.curriculum->>'objective','')))=0
       or c.curriculum->'difficulty' is null
       or length(btrim(coalesce(c.flashcard->>'front','')))=0
       or length(btrim(coalesce(c.flashcard->>'back','')))=0
       or case when jsonb_typeof(c.mcqs)='array'
          then jsonb_array_length(c.mcqs)<>3 else true end)
     and not exists(select 1 from public.concept_revisions r
       where r.concept_id=c.id and r.status in
         ('draft','generating','validation_failed','pending_review',
          'changes_requested','approved'))
     and not exists(select 1 from public.editorial_legacy_batch_entries e
       where e.concept_id=c.id and e.status='ready_for_review');
  select id into v_active_batch from public.editorial_legacy_batches
   where status in ('queued','running','paused') limit 1;
  return jsonb_build_object('eligible_count',v_count,
    'active_batch_id',v_active_batch,'configured',coalesce(p_configured,false));
end
$$;

revoke all on function public.edge_api_editorial_legacy_eligibility(
  uuid,uuid,text,uuid,boolean
) from public, anon, authenticated;
grant execute on function public.edge_api_editorial_legacy_eligibility(
  uuid,uuid,text,uuid,boolean
) to service_role;

create or replace function public.edge_api_editorial_create_legacy_batch(
  p_user_id uuid, p_session_id uuid, p_aal text, p_topic_id uuid,
  p_request_id uuid, p_note text, p_name text, p_quota_limit integer,
  p_model text, p_configured boolean, p_fingerprint text
)
returns jsonb
language plpgsql volatile
set search_path = ''
as $$
declare
  v_actor jsonb;
  v_receipt public.editorial_request_receipts%rowtype;
  v_batch_id uuid;
  v_count integer;
  v_result jsonb;
  v_note text;
begin
  if p_topic_id is null or p_request_id is null or p_note is null
    or length(p_note)<10 or length(p_note)>4000
    or p_name is null or p_name !~ '^[a-z0-9][a-z0-9-]{2,119}$'
    or p_quota_limit is null or p_quota_limit<1 or p_quota_limit>500
    or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then
    return jsonb_build_object('error','invalid');
  end if;
  v_actor := public.edge_api_editorial_authorize(
    p_user_id,p_session_id,p_aal,'request_generation');
  if v_actor ? 'error' then return v_actor; end if;
  perform pg_catalog.pg_advisory_xact_lock(274,263);
  v_actor := public.edge_api_editorial_authorize(
    p_user_id,p_session_id,p_aal,'request_generation');
  if v_actor ? 'error' then return v_actor; end if;
  perform pg_catalog.pg_advisory_xact_lock(195,1);
  v_actor := public.edge_api_editorial_authorize(
    p_user_id,p_session_id,p_aal,'request_generation');
  if v_actor ? 'error' then return v_actor; end if;
  select * into v_receipt from public.editorial_request_receipts
    where actor_id=p_user_id and request_id=p_request_id;
  if found then
    if v_receipt.fingerprint<>p_fingerprint then
      return jsonb_build_object('error','receipt_conflict');
    end if;
    return v_receipt.result;
  end if;
  if not coalesce(p_configured,false) then
    return jsonb_build_object('error','legacy_disabled');
  end if;
  if p_model is null or p_model !~ '^gemini-3' then
    return jsonb_build_object('error','review_conflict','message',
      'Legacy enrichment requires a Gemini 3 model');
  end if;
  if exists(select 1 from public.editorial_legacy_batches
    where status in ('queued','running','paused')) then
    return jsonb_build_object('error','review_conflict','message',
      'Finish or cancel the active subject batch before selecting another');
  end if;
  if not exists(select 1 from public.topics
    where id=p_topic_id and is_active for update) then
    return jsonb_build_object('error','review_conflict','message',
      'Choose an active subject');
  end if;
  select count(*)::integer into v_count
    from public.concepts c join public.subtopics s on s.id=c.subtopic_id
    where c.topic_id=p_topic_id and c.status='published' and s.is_active
      and (not exists(select 1 from public.editorial_publications p
        where p.concept_id=c.id and p.content_version=c.content_version)
        or length(btrim(coalesce(c.curriculum->>'objective','')))=0
        or c.curriculum->'difficulty' is null
        or length(btrim(coalesce(c.flashcard->>'front','')))=0
        or length(btrim(coalesce(c.flashcard->>'back','')))=0
        or case when jsonb_typeof(c.mcqs)='array'
          then jsonb_array_length(c.mcqs)<>3 else true end)
      and not exists(select 1 from public.concept_revisions r
        where r.concept_id=c.id and r.status in
          ('draft','generating','validation_failed','pending_review','changes_requested','approved'))
      and not exists(select 1 from public.editorial_legacy_batch_entries e
        where e.concept_id=c.id and e.status='ready_for_review');
  if v_count=0 then
    return jsonb_build_object('error','review_conflict','message',
      'This subject has no eligible published lessons to enrich');
  end if;
  if v_count>p_quota_limit then
    return jsonb_build_object('error','review_conflict','message',
      'Quota limit is below this subject’s eligible lesson count');
  end if;
  v_note := regexp_replace(p_note,'^[[:space:]]+|[[:space:]]+$','','g');
  if length(v_note)<10 then
    return jsonb_build_object('error','review_conflict','message',
      'Record a substantive note of at least 10 characters');
  end if;
  insert into public.editorial_legacy_batches
    (topic_id,name,requested_by,model,prompt_version,discovered_count,quota_limit)
    values(p_topic_id,p_name,p_user_id,p_model,
      'legacy-complete-card-v6-reference-free',v_count,p_quota_limit)
    returning id into v_batch_id;
  insert into public.editorial_legacy_batch_entries
    (batch_id,concept_id,base_version,source_body)
    select v_batch_id,c.id,c.content_version,jsonb_build_object(
      'title',c.title,'summary',c.summary,'example',c.example,
      'curriculum',c.curriculum,'flashcard',c.flashcard,'mcqs',c.mcqs,
      'topic_id',c.topic_id,'subtopic_id',c.subtopic_id,'subtopic_slug',s.slug)
    from public.concepts c join public.subtopics s on s.id=c.subtopic_id
    where c.topic_id=p_topic_id and c.status='published' and s.is_active
      and (not exists(select 1 from public.editorial_publications p
        where p.concept_id=c.id and p.content_version=c.content_version)
        or length(btrim(coalesce(c.curriculum->>'objective','')))=0
        or c.curriculum->'difficulty' is null
        or length(btrim(coalesce(c.flashcard->>'front','')))=0
        or length(btrim(coalesce(c.flashcard->>'back','')))=0
        or case when jsonb_typeof(c.mcqs)='array'
          then jsonb_array_length(c.mcqs)<>3 else true end)
      and not exists(select 1 from public.concept_revisions r
        where r.concept_id=c.id and r.status in
          ('draft','generating','validation_failed','pending_review','changes_requested','approved'))
      and not exists(select 1 from public.editorial_legacy_batch_entries e
        where e.concept_id=c.id and e.status='ready_for_review')
    order by c.created_at,c.id;
  insert into public.editorial_workflow_events
    (topic_id,actor_id,registered_name,action,note,details)
    values(p_topic_id,p_user_id,v_actor->>'approved_name',
      'generation_requested',v_note,jsonb_build_object(
        'kind','legacy_enrichment','batch_id',v_batch_id,'eligible',v_count));
  select public.edge_api_editorial_legacy_batch_public(b) into v_result
    from public.editorial_legacy_batches b where id=v_batch_id;
  insert into public.editorial_request_receipts
    (actor_id,request_id,fingerprint,result)
    values(p_user_id,p_request_id,p_fingerprint,v_result);
  return v_result;
end
$$;

revoke all on function public.edge_api_editorial_create_legacy_batch(
  uuid,uuid,text,uuid,uuid,text,text,integer,text,boolean,text
) from public, anon, authenticated;
grant execute on function public.edge_api_editorial_create_legacy_batch(
  uuid,uuid,text,uuid,uuid,text,text,integer,text,boolean,text
) to service_role;

create or replace function public.edge_worker_finish_legacy_enrichment(
  p_id uuid,p_token uuid,p_enabled boolean,p_failure text,p_body jsonb
) returns text language plpgsql volatile security definer set search_path='' as $$
declare
  v_entry public.editorial_legacy_batch_entries%rowtype;
  v_batch public.editorial_legacy_batches%rowtype;
  v_concept public.concepts%rowtype;
  v_subtopic_slug text;
  v_state text;
  v_code text;
  v_revision uuid;
  v_body jsonb;
begin
  if p_failure is not null and p_failure not in
     ('rate_limited','provider_error','provider_configuration',
      'validation_failed','package_invalid','source_missing',
      'safety_blocked','source_changed') then
    raise exception 'Invalid legacy enrichment failure';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(274,263);
  perform pg_catalog.pg_advisory_xact_lock(195,1);
  select * into v_entry from public.editorial_legacy_batch_entries
    where id=p_id for update;
  if not found or v_entry.status<>'generating' or
     v_entry.claim_token is distinct from p_token then return 'superseded'; end if;
  select * into v_batch from public.editorial_legacy_batches
    where id=v_entry.batch_id for update;
  if v_batch.status<>'running' or not coalesce(p_enabled,false) then
    v_state := case when v_batch.status in
      ('cancelled','failed','completed') then 'skipped' else 'queued' end;
    v_code := 'batch_stopped';
  elsif not public.edge_worker_editorial_requester_active(
      v_batch.requested_by,null) then
    v_state := 'skipped'; v_code := 'requester_inactive';
  elsif p_failure is not null then
    v_state := case when p_failure in
      ('validation_failed','package_invalid','source_missing',
       'safety_blocked','provider_configuration') then 'blocked'
      when v_entry.attempts>=3 then 'failed' else 'queued' end;
    v_code := p_failure;
  else
    select * into v_concept from public.concepts
      where id=v_entry.concept_id for update;
    select slug into v_subtopic_slug from public.subtopics
      where id=v_concept.subtopic_id;
    if v_concept.status<>'published' or
       v_concept.content_version<>v_entry.base_version or
       exists(select 1 from public.concept_revisions r
         where r.concept_id=v_entry.concept_id and r.status in
           ('draft','generating','validation_failed','pending_review',
            'changes_requested','approved')) then
      v_state := 'skipped'; v_code := 'source_changed';
    elsif p_body is null or jsonb_typeof(p_body)<>'object' or
       jsonb_typeof(p_body->'curriculum')<>'object' or
       p_body->>'title' is distinct from v_entry.source_body->>'title' or
       p_body->>'subtopic_slug' is distinct from v_subtopic_slug or
       length(coalesce(p_body->'curriculum'->>'objective',''))<15 or
       coalesce(p_body->'curriculum'->>'difficulty','') !~ '^[1-3]$' then
      v_state := 'blocked'; v_code := 'validation_failed';
    else
      v_body := jsonb_set(p_body, '{curriculum}',
        (p_body->'curriculum') - 'references', false);
      if public.edge_api_editorial_candidate_problem(
        v_concept.id,v_concept.slug,v_body) is not null then
        v_state := 'blocked'; v_code := 'validation_failed';
      else
        insert into public.concept_revisions(concept_id,base_version,body)
          values(v_entry.concept_id,v_entry.base_version,v_body)
          returning id into v_revision;
        update public.editorial_legacy_batch_entries set
          status='ready_for_review',result_revision_id=v_revision,
          claim_token=null,claimed_at=null,failure_code=null,
          updated_at=clock_timestamp() where id=p_id;
        perform public.edge_worker_legacy_finish_empty(v_entry.batch_id);
        return 'ready_for_review';
      end if;
    end if;
  end if;
  update public.editorial_legacy_batch_entries set status=v_state,
    claim_token=null,claimed_at=null,failure_code=v_code,
    updated_at=clock_timestamp() where id=p_id;
  perform public.edge_worker_legacy_finish_empty(v_entry.batch_id);
  return v_state;
end
$$;

revoke all on function public.edge_worker_finish_legacy_enrichment(
  uuid,uuid,boolean,text,jsonb
) from public, anon, authenticated;
grant execute on function public.edge_worker_finish_legacy_enrichment(
  uuid,uuid,boolean,text,jsonb
) to service_role;

commit;
