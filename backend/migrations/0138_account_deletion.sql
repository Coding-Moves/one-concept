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

create function public.edge_api_account_deletion_check(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_avatar_ref text;
begin
  if p_user_id is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  if exists (select 1 from public.editorial_memberships where user_id = p_user_id)
     or exists (select 1 from public.editorial_legacy_batches where requested_by = p_user_id) then
    return jsonb_build_object('allowed', false, 'reason', 'editorial_account');
  end if;
  select avatar_url into v_avatar_ref
    from public.profiles
   where id = p_user_id;
  return jsonb_build_object('allowed', true, 'avatar_ref', v_avatar_ref);
end;
$$;

revoke all on function public.edge_api_account_deletion_check(uuid)
  from public, anon, authenticated;
grant execute on function public.edge_api_account_deletion_check(uuid)
  to service_role;

commit;
