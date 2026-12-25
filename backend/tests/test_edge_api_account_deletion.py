"""Account deletion check and cascade delete semantics against PostgreSQL 16."""

import json
import uuid
from datetime import date

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError


CHECK = text("select public.edge_api_account_deletion_check(:uid)")


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


@pytest.mark.asyncio
async def test_account_deletion_check_requires_service_role_and_handles_invalid_input(session):
    assert decoded(await session.scalar(CHECK, {"uid": None})) == {"error": "invalid"}
    assert decoded(await session.scalar(CHECK, {"uid": uuid.uuid4()})) == {
        "allowed": True,
        "avatar_ref": None,
    }
    permissions = (await session.execute(text("""
        select has_function_privilege('anon',
                 'public.edge_api_account_deletion_check(uuid)', 'EXECUTE'),
               has_function_privilege('authenticated',
                 'public.edge_api_account_deletion_check(uuid)', 'EXECUTE'),
               has_function_privilege('service_role',
                 'public.edge_api_account_deletion_check(uuid)', 'EXECUTE')
    """))).one()
    assert permissions == (False, False, True)


@pytest.mark.asyncio
async def test_learner_with_quiz_attempts_avatar_and_connections_deletes_cleanly(
    sessionmaker_for_test, user
):
    other_user = uuid.uuid4()
    avatar_key = f"avatars/{user}/{'a' * 32}.jpg"
    question_payload = json.dumps([
        {
            "id": "q1",
            "prompt": "Prompt",
            "options": ["A", "B", "C", "D"],
            "correct_index": 0,
            "explanation": "Because",
        }
    ])
    answers_payload = json.dumps([{"question_id": "q1", "selected_index": 0}])

    async with sessionmaker_for_test() as session:
        await session.execute(
            text("insert into auth.users (id, email) values (:id, :email)"),
            {"id": other_user, "email": f"{other_user}@example.invalid"},
        )
        await session.execute(
            text("update public.profiles set avatar_url = :key where id = :uid"),
            {"key": avatar_key, "uid": user},
        )
        await session.execute(
            text("""
                insert into public.device_tokens (user_id, expo_push_token, platform)
                values (:uid, :token, 'android')
            """),
            {"uid": user, "token": f"ExponentPushToken[{user}]"},
        )
        await session.execute(
            text("""
                insert into public.edge_api_request_buckets (user_id, kind, tokens, updated_at)
                values (:uid, 'write', 1.0, now())
            """),
            {"uid": user},
        )
        low_user, high_user = sorted([user, other_user])
        await session.execute(
            text("""
                insert into public.connections (low_user, high_user, initiator, state)
                values (:low, :high, :init, 'accepted')
            """),
            {"low": low_user, "high": high_user, "init": user},
        )
        await session.execute(
            text("""
                insert into public.profile_connections (source_user_id, target_user_id)
                values (:src, :dst)
            """),
            {"src": user, "dst": other_user},
        )
        await session.execute(
            text("""
                insert into public.connection_blocks (owner_id, target_id)
                values (:owner, :target)
            """),
            {"owner": user, "target": other_user},
        )

        # Create a concept + subtopic completion + subtopic quiz + attempt for user.
        topic_id = await session.scalar(
            text("select id from public.topics where is_active limit 1")
        )
        subtopic_id = await session.scalar(
            text("""
                insert into public.subtopics (topic_id, slug, name)
                values (:tid, :slug, 'Deletion Test Subtopic')
                returning id
            """),
            {"tid": topic_id, "slug": f"del-sub-{uuid.uuid4().hex[:8]}"},
        )
        concept_id = await session.scalar(
            text("""
                insert into public.concepts (topic_id, subtopic_id, slug, title, summary)
                values (:tid, :sid, :slug, 'Test Concept', 'Summary')
                returning id
            """),
            {"tid": topic_id, "sid": subtopic_id, "slug": f"del-concept-{uuid.uuid4().hex[:8]}"},
        )
        await session.execute(
            text("""
                insert into public.user_concept_completions (user_id, concept_id)
                values (:uid, :cid)
            """),
            {"uid": user, "cid": concept_id},
        )
        completion_id = await session.scalar(
            text("""
                insert into public.user_subtopic_completions
                  (user_id, subtopic_id, catalog_concept_ids, catalog_signature)
                values (:uid, :sid, array[:cid]::uuid[], :sig)
                returning id
            """),
            {
                "uid": user,
                "sid": subtopic_id,
                "cid": concept_id,
                "sig": "a" * 64,
            },
        )
        subtopic_quiz_id = await session.scalar(
            text("""
                insert into public.subtopic_quizzes
                  (user_id, subtopic_completion_id, questions)
                values (:uid, :cid, cast(:questions as jsonb))
                returning id
            """),
            {"uid": user, "cid": completion_id, "questions": question_payload},
        )
        await session.execute(
            text("""
                insert into public.subtopic_quiz_attempts
                  (quiz_id, user_id, answers, correct_count)
                values (:qid, :uid, cast(:answers as jsonb), 1)
            """),
            {"qid": subtopic_quiz_id, "uid": user, "answers": answers_payload},
        )

        # Create weekly quiz + notification + attempt for BOTH user and other_user.
        weekly_quiz_id = await session.scalar(
            text("""
                insert into public.weekly_quizzes (user_id, week_start, questions)
                values (:uid, :week, cast(:questions as jsonb))
                returning id
            """),
            {"uid": user, "week": date(2026, 10, 12), "questions": question_payload},
        )
        await session.execute(
            text("""
                insert into public.weekly_quiz_notifications (quiz_id, expo_push_token)
                values (:qid, :token)
            """),
            {"qid": weekly_quiz_id, "token": f"ExponentPushToken[{user}]"},
        )
        await session.execute(
            text("""
                insert into public.weekly_quiz_attempts
                  (quiz_id, user_id, answers, correct_count)
                values (:qid, :uid, cast(:answers as jsonb), 1)
            """),
            {"qid": weekly_quiz_id, "uid": user, "answers": answers_payload},
        )

        other_weekly_quiz_id = await session.scalar(
            text("""
                insert into public.weekly_quizzes (user_id, week_start, questions)
                values (:uid, :week, cast(:questions as jsonb))
                returning id
            """),
            {"uid": other_user, "week": date(2026, 10, 12), "questions": question_payload},
        )
        await session.execute(
            text("""
                insert into public.weekly_quiz_attempts
                  (quiz_id, user_id, answers, correct_count)
                values (:qid, :uid, cast(:answers as jsonb), 1)
            """),
            {"qid": other_weekly_quiz_id, "uid": other_user, "answers": answers_payload},
        )
        await session.commit()

        # Check returns allowed + avatar key.
        assert decoded(await session.scalar(CHECK, {"uid": user})) == {
            "allowed": True,
            "avatar_ref": avatar_key,
        }

        # Active-account quiz attempts stay strictly immutable for both UPDATE and DELETE.
        for stmt in (
            "update public.weekly_quiz_attempts set correct_count = 7 where user_id = :uid",
            "delete from public.weekly_quiz_attempts where user_id = :uid",
            "update public.subtopic_quiz_attempts set correct_count = 7 where user_id = :uid",
            "delete from public.subtopic_quiz_attempts where user_id = :uid",
        ):
            with pytest.raises(Exception, match="immutable"):
                await session.execute(text(stmt), {"uid": user})
            await session.rollback()

        # Hard-deleting auth.users cascades cleanly across all learner tables.
        await session.execute(
            text("delete from auth.users where id = :uid"),
            {"uid": user},
        )
        await session.commit()

        for table, column in (
            ("auth.users", "id"),
            ("public.profiles", "id"),
            ("public.user_topics", "user_id"),
            ("public.device_tokens", "user_id"),
            ("public.notification_preferences", "user_id"),
            ("public.edge_api_request_buckets", "user_id"),
            ("public.user_concept_completions", "user_id"),
            ("public.user_subtopic_completions", "user_id"),
            ("public.subtopic_quizzes", "user_id"),
            ("public.subtopic_quiz_attempts", "user_id"),
            ("public.weekly_quizzes", "user_id"),
            ("public.weekly_quiz_attempts", "user_id"),
            ("public.profile_connections", "source_user_id"),
            ("public.connection_blocks", "owner_id"),
        ):
            remaining = await session.scalar(
                text(f"select count(*) from {table} where {column} = :uid"),
                {"uid": user},
            )
            assert remaining == 0, f"{table} still has rows for deleted user"

        assert await session.scalar(
            text("select count(*) from public.weekly_quiz_notifications where quiz_id = :qid"),
            {"qid": weekly_quiz_id},
        ) == 0
        assert await session.scalar(
            text("select count(*) from public.connections where low_user = :uid or high_user = :uid"),
            {"uid": user},
        ) == 0

        # The unrelated learner remains completely intact.
        assert await session.scalar(
            text("select count(*) from public.profiles where id = :uid"),
            {"uid": other_user},
        ) == 1
        assert await session.scalar(
            text("select count(*) from public.weekly_quiz_attempts where user_id = :uid"),
            {"uid": other_user},
        ) == 1


@pytest.mark.asyncio
async def test_editorial_members_and_legacy_batch_requesters_are_blocked_from_self_delete(
    sessionmaker_for_test, user
):
    async with sessionmaker_for_test() as session:
        await session.execute(
            text("""
                insert into public.editorial_memberships (user_id, invited_email, status)
                values (:uid, :email, 'active')
            """),
            {"uid": user, "email": f"{user}@example.invalid"},
        )
        await session.commit()

        assert decoded(await session.scalar(CHECK, {"uid": user})) == {
            "allowed": False,
            "reason": "editorial_account",
        }

        await session.execute(
            text("update public.editorial_memberships set status = 'revoked' where user_id = :uid"),
            {"uid": user},
        )
        await session.commit()
        assert decoded(await session.scalar(CHECK, {"uid": user})) == {
            "allowed": False,
            "reason": "editorial_account",
        }

        topic_id = await session.scalar(
            text("select id from public.topics where is_active limit 1")
        )
        await session.execute(
            text("""
                insert into public.editorial_legacy_batches
                  (topic_id, name, model, prompt_version, quota_limit, requested_by)
                values (:tid, :name, 'gemini-3.1-flash-lite', 'v1', 5, :uid)
            """),
            {"tid": topic_id, "name": f"del-batch-{uuid.uuid4().hex[:8]}", "uid": user},
        )
        await session.execute(
            text("delete from public.editorial_memberships where user_id = :uid"),
            {"uid": user},
        )
        await session.commit()

        assert decoded(await session.scalar(CHECK, {"uid": user})) == {
            "allowed": False,
            "reason": "editorial_account",
        }
        with pytest.raises(IntegrityError):
            await session.execute(
                text("delete from auth.users where id = :uid"),
                {"uid": user},
            )
        await session.rollback()
