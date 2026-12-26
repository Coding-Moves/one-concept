-- Allow permanent self-service deletion of learner accounts while preserving
-- quiz attempt immutability for active accounts and editorial audit history.
begin;

alter table public.weekly_quiz_attempts
  drop constraint weekly_quiz_attempts_quiz_id_fkey,
  add constraint weekly_quiz_attempts_quiz_id_fkey
    foreign key (quiz_id) references public.weekly_quizzes(id) on delete cascade;

alter table public.subtopic_quizzes
  drop constraint subtopic_quizzes_subtopic_completion_id_fkey,
  add constraint subtopic_quizzes_subtopic_completion_id_fkey
    foreign key (subtopic_completion_id)
    references public.user_subtopic_completions(id) on delete cascade,
  drop constraint subtopic_quizzes_completion_owner_fkey,
  add constraint subtopic_quizzes_completion_owner_fkey
    foreign key (subtopic_completion_id, user_id)
    references public.user_subtopic_completions(id, user_id) on delete cascade;

alter table public.subtopic_quiz_attempts
  drop constraint subtopic_quiz_attempts_quiz_id_fkey,
  add constraint subtopic_quiz_attempts_quiz_id_fkey
    foreign key (quiz_id) references public.subtopic_quizzes(id) on delete cascade,
  drop constraint subtopic_quiz_attempts_quiz_owner_fkey,
  add constraint subtopic_quiz_attempts_quiz_owner_fkey
    foreign key (quiz_id, user_id)
    references public.subtopic_quizzes(id, user_id) on delete cascade;

create or replace function public.reject_weekly_quiz_attempt_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.profiles where id = old.user_id) then
    return old;
  end if;
  raise exception 'weekly quiz attempts are immutable';
end;
$$;

create or replace function public.reject_subtopic_quiz_attempt_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.profiles where id = old.user_id) then
    return old;
  end if;
  raise exception 'subtopic quiz attempts are immutable';
end;
$$;

create table public.profile_avatar_ops (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('upload', 'delete')),
  expires_at timestamptz not null
);

create index profile_avatar_ops_user_kind_expires_idx
  on public.profile_avatar_ops (user_id, kind, expires_at);

alter table public.profile_avatar_ops enable row level security;
revoke all on public.profile_avatar_ops from public, anon, authenticated;
grant select, insert, update, delete on public.profile_avatar_ops to service_role;

create or replace function public.edge_api_set_avatar(
  p_user_id uuid, p_avatar_key text, p_compact boolean, p_today date default null
)
returns jsonb
language plpgsql volatile
set search_path = ''
as $$
declare
  v_old text;
  v_prefix text;
begin
  if p_user_id is null or p_compact is null then
    return jsonb_build_object('error','invalid');
  end if;
  v_prefix := 'avatars/'||p_user_id::text||'/';
  if p_avatar_key is not null and
    (left(p_avatar_key,length(v_prefix))<>v_prefix or
      substring(p_avatar_key from length(v_prefix)+1) !~ '^[a-f0-9]{32}[.]jpg$') then
    return jsonb_build_object('error','invalid');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('profile_avatar_ops:' || p_user_id::text, 0)
  );
  select avatar_url into v_old from public.profiles
    where id=p_user_id for update;
  if not found then return null; end if;
  delete from public.profile_avatar_ops
   where user_id = p_user_id
     and expires_at <= pg_catalog.clock_timestamp();
  if exists (
    select 1 from public.profile_avatar_ops
     where user_id = p_user_id
       and kind = 'delete'
  ) then
    return jsonb_build_object('error', 'account_deleting');
  end if;
  update public.profiles set avatar_url=p_avatar_key where id=p_user_id;
  return jsonb_build_object(
    'state',public.edge_api_profile_snapshot(p_user_id,p_compact,p_today),
    'old_avatar_ref',v_old);
end
$$;

create function public.edge_api_avatar_upload_begin(p_user_id uuid, p_op_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_op_id is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('profile_avatar_ops:' || p_user_id::text, 0)
  );
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    return null;
  end if;
  delete from public.profile_avatar_ops
   where user_id = p_user_id
     and expires_at <= pg_catalog.clock_timestamp();
  if exists (
    select 1 from public.profile_avatar_ops
     where user_id = p_user_id
       and kind = 'delete'
  ) then
    return jsonb_build_object('allowed', false, 'reason', 'account_deleting');
  end if;
  insert into public.profile_avatar_ops (id, user_id, kind, expires_at)
  values (p_op_id, p_user_id, 'upload', pg_catalog.clock_timestamp() + interval '60 seconds')
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('error', 'invalid');
  end if;
  return jsonb_build_object('allowed', true);
end;
$$;

create function public.edge_api_avatar_op_end(p_user_id uuid, p_op_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_op_id is null then
    return false;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('profile_avatar_ops:' || p_user_id::text, 0)
  );
  delete from public.profile_avatar_ops
   where id = p_op_id
     and user_id = p_user_id;
  return true;
end;
$$;

create function public.edge_api_account_deletion_begin(p_user_id uuid, p_op_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_avatar_ref text;
begin
  if p_user_id is null or p_op_id is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('profile_avatar_ops:' || p_user_id::text, 0)
  );
  if not exists (select 1 from auth.users where id = p_user_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select avatar_url into v_avatar_ref
    from public.profiles
   where id = p_user_id
     for update;
  if exists (select 1 from public.editorial_memberships where user_id = p_user_id)
     or exists (select 1 from public.editorial_legacy_batches where requested_by = p_user_id) then
    return jsonb_build_object('allowed', false, 'reason', 'editorial_account');
  end if;
  delete from public.profile_avatar_ops
   where user_id = p_user_id
     and expires_at <= pg_catalog.clock_timestamp();
  if exists (
    select 1 from public.profile_avatar_ops
     where user_id = p_user_id
       and kind = 'upload'
  ) then
    return jsonb_build_object('allowed', false, 'reason', 'avatar_write_in_progress');
  end if;
  if exists (
    select 1 from public.profile_avatar_ops
     where user_id = p_user_id
       and kind = 'delete'
  ) then
    return jsonb_build_object('allowed', false, 'reason', 'deletion_in_progress');
  end if;
  insert into public.profile_avatar_ops (id, user_id, kind, expires_at)
  values (p_op_id, p_user_id, 'delete', pg_catalog.clock_timestamp() + interval '120 seconds')
  on conflict (id) do nothing;
  if not found then
    return jsonb_build_object('error', 'invalid');
  end if;
  return jsonb_build_object('allowed', true, 'avatar_ref', v_avatar_ref);
end;
$$;

create function public.edge_api_account_deletion_confirm(p_user_id uuid, p_op_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_op_id is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('profile_avatar_ops:' || p_user_id::text, 0)
  );
  perform 1 from public.profiles where id = p_user_id for update;
  if exists (select 1 from public.editorial_memberships where user_id = p_user_id)
     or exists (select 1 from public.editorial_legacy_batches where requested_by = p_user_id) then
    delete from public.profile_avatar_ops
     where id = p_op_id and user_id = p_user_id;
    return jsonb_build_object('ok', false, 'reason', 'editorial_account');
  end if;
  delete from public.profile_avatar_ops
   where user_id = p_user_id
     and expires_at <= pg_catalog.clock_timestamp();
  if exists (
    select 1 from public.profile_avatar_ops
     where user_id = p_user_id
       and kind = 'upload'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'avatar_write_in_progress');
  end if;
  update public.profile_avatar_ops
     set expires_at = pg_catalog.clock_timestamp() + interval '60 seconds'
   where id = p_op_id
     and user_id = p_user_id
     and kind = 'delete'
     and expires_at > pg_catalog.clock_timestamp();
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'lease_expired');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.edge_api_avatar_upload_begin(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.edge_api_avatar_upload_begin(uuid, uuid)
  to service_role;

revoke all on function public.edge_api_avatar_op_end(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.edge_api_avatar_op_end(uuid, uuid)
  to service_role;

revoke all on function public.edge_api_account_deletion_begin(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.edge_api_account_deletion_begin(uuid, uuid)
  to service_role;

revoke all on function public.edge_api_account_deletion_confirm(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.edge_api_account_deletion_confirm(uuid, uuid)
  to service_role;

commit;
