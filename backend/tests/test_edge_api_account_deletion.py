"""Account deletion serialization, eligibility checks, and cascade delete semantics against PostgreSQL 16."""

import json
import uuid
from datetime import date

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError


DELETE_BEGIN = text("select public.edge_api_account_deletion_begin(:uid, :op_id)")
DELETE_CONFIRM = text("select public.edge_api_account_deletion_confirm(:uid, :op_id)")
UPLOAD_BEGIN = text("select public.edge_api_avatar_upload_begin(:uid, :op_id)")
OP_END = text("select public.edge_api_avatar_op_end(:uid, :op_id)")
SET_AVATAR = text("select public.edge_api_set_avatar(:uid, :key, :compact, :day)")


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


@pytest.mark.asyncio
async def test_account_deletion_rpcs_and_ops_table_require_service_role_and_validate_inputs(session):
    op_id = uuid.uuid4()
    assert decoded(await session.scalar(DELETE_BEGIN, {"uid": None, "op_id": op_id})) == {"error": "invalid"}
    assert decoded(await session.scalar(DELETE_BEGIN, {"uid": uuid.uuid4(), "op_id": None})) == {"error": "invalid"}
    assert decoded(await session.scalar(DELETE_BEGIN, {"uid": uuid.uuid4(), "op_id": op_id})) == {
        "error": "not_found",
    }
    assert decoded(await session.scalar(DELETE_CONFIRM, {"uid": None, "op_id": op_id})) == {
        "ok": False,
        "reason": "invalid",
    }
    assert decoded(await session.scalar(UPLOAD_BEGIN, {"uid": None, "op_id": op_id})) == {"error": "invalid"}
    assert await session.scalar(UPLOAD_BEGIN, {"uid": uuid.uuid4(), "op_id": op_id}) is None
    assert await session.scalar(OP_END, {"uid": None, "op_id": op_id}) is False

    for signature in (
        "public.edge_api_avatar_upload_begin(uuid,uuid)",
        "public.edge_api_avatar_op_end(uuid,uuid)",
        "public.edge_api_account_deletion_begin(uuid,uuid)",
        "public.edge_api_account_deletion_confirm(uuid,uuid)",
    ):
        permissions = (await session.execute(text("""
            select has_function_privilege('anon', :sig, 'EXECUTE'),
                   has_function_privilege('authenticated', :sig, 'EXECUTE'),
                   has_function_privilege('service_role', :sig, 'EXECUTE'),
                   (select prosecdef and proconfig @> array['search_path=""']::text[]
                      from pg_proc where oid = to_regprocedure(:sig))
        """), {"sig": signature})).one()
        assert permissions == (False, False, True, True), signature

    table_perms = (await session.execute(text("""
        select c.relrowsecurity,
               has_table_privilege('anon', 'public.profile_avatar_ops', 'SELECT'),
               has_table_privilege('authenticated', 'public.profile_avatar_ops', 'SELECT'),
               has_table_privilege('service_role', 'public.profile_avatar_ops', 'SELECT,INSERT,UPDATE,DELETE')
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname = 'profile_avatar_ops'
    """))).one()
    assert table_perms == (True, False, False, True)


@pytest.mark.asyncio
async def test_avatar_upload_and_account_deletion_leases_serialize_mutually(
    sessionmaker_for_test, user
):
    upload_op_1 = uuid.uuid4()
    upload_op_2 = uuid.uuid4()
    delete_op_1 = uuid.uuid4()
    delete_op_2 = uuid.uuid4()
    avatar_key = f"avatars/{user}/{'b' * 32}.jpg"

    async with sessionmaker_for_test() as session:
        # Two concurrent avatar uploads are permitted; duplicate op_id is rejected.
        assert decoded(await session.scalar(UPLOAD_BEGIN, {"uid": user, "op_id": upload_op_1})) == {
            "allowed": True,
        }
        assert decoded(await session.scalar(UPLOAD_BEGIN, {"uid": user, "op_id": upload_op_1})) == {
            "error": "invalid",
        }
        assert decoded(await session.scalar(UPLOAD_BEGIN, {"uid": user, "op_id": upload_op_2})) == {
            "allowed": True,
        }

        # While any upload lease is active, account deletion is blocked.
        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": delete_op_1})) == {
            "allowed": False,
            "reason": "avatar_write_in_progress",
        }

        # Ending only the first upload keeps deletion blocked while the second is active.
        assert await session.scalar(OP_END, {"uid": user, "op_id": upload_op_1}) is True
        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": delete_op_1})) == {
            "allowed": False,
            "reason": "avatar_write_in_progress",
        }

        # Ending the second upload unblocks deletion.
        assert await session.scalar(OP_END, {"uid": user, "op_id": upload_op_2}) is True
        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": delete_op_1})) == {
            "allowed": True,
            "avatar_ref": None,
        }

        # While deletion is active, uploads, set_avatar, and concurrent deletions are blocked.
        assert decoded(await session.scalar(UPLOAD_BEGIN, {"uid": user, "op_id": uuid.uuid4()})) == {
            "allowed": False,
            "reason": "account_deleting",
        }
        assert decoded(await session.scalar(SET_AVATAR, {
            "uid": user, "key": avatar_key, "compact": True, "day": date(2026, 10, 15),
        })) == {"error": "account_deleting"}
        assert decoded(await session.scalar(SET_AVATAR, {
            "uid": user, "key": None, "compact": True, "day": date(2026, 10, 15),
        })) == {"error": "account_deleting"}
        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": delete_op_2})) == {
            "allowed": False,
            "reason": "deletion_in_progress",
        }

        # Confirm succeeds for the owning op_id, extends its TTL, and rejects wrong op_id.
        assert decoded(await session.scalar(DELETE_CONFIRM, {"uid": user, "op_id": delete_op_2})) == {
            "ok": False,
            "reason": "lease_expired",
        }
        assert decoded(await session.scalar(DELETE_CONFIRM, {"uid": user, "op_id": delete_op_1})) == {
            "ok": True,
        }

        # If the lease expires before confirm, confirm fails closed and upload is unblocked.
        await session.execute(
            text("update public.profile_avatar_ops set expires_at = clock_timestamp() - interval '1 second' where id = :op_id"),
            {"op_id": delete_op_1},
        )
        assert decoded(await session.scalar(DELETE_CONFIRM, {"uid": user, "op_id": delete_op_1})) == {
            "ok": False,
            "reason": "lease_expired",
        }
        upload_op_3 = uuid.uuid4()
        assert decoded(await session.scalar(UPLOAD_BEGIN, {"uid": user, "op_id": upload_op_3})) == {
            "allowed": True,
        }
        assert await session.scalar(OP_END, {"uid": user, "op_id": upload_op_3}) is True

        # If editorial access is granted between begin and confirm, confirm blocks and clears the lease.
        delete_op_3 = uuid.uuid4()
        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": delete_op_3})) == {
            "allowed": True,
            "avatar_ref": None,
        }
        await session.execute(
            text("""
                insert into public.editorial_memberships (user_id, invited_email, status)
                values (:uid, :email, 'active')
            """),
            {"uid": user, "email": f"{user}@example.invalid"},
        )
        assert decoded(await session.scalar(DELETE_CONFIRM, {"uid": user, "op_id": delete_op_3})) == {
            "ok": False,
            "reason": "editorial_account",
        }
        assert await session.scalar(
            text("select count(*) from public.profile_avatar_ops where user_id = :uid"),
            {"uid": user},
        ) == 0
        await session.rollback()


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

        # Begin acquires a delete lease and returns allowed + avatar key; confirm validates it.
        delete_op = uuid.uuid4()
        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": delete_op})) == {
            "allowed": True,
            "avatar_ref": avatar_key,
        }
        assert decoded(await session.scalar(DELETE_CONFIRM, {"uid": user, "op_id": delete_op})) == {
            "ok": True,
        }
        await session.commit()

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
            ("public.profile_avatar_ops", "user_id"),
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

        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": uuid.uuid4()})) == {
            "allowed": False,
            "reason": "editorial_account",
        }

        await session.execute(
            text("update public.editorial_memberships set status = 'revoked' where user_id = :uid"),
            {"uid": user},
        )
        await session.commit()
        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": uuid.uuid4()})) == {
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

        assert decoded(await session.scalar(DELETE_BEGIN, {"uid": user, "op_id": uuid.uuid4()})) == {
            "allowed": False,
            "reason": "editorial_account",
        }
        with pytest.raises(IntegrityError):
            await session.execute(
                text("delete from auth.users where id = :uid"),
                {"uid": user},
            )
        await session.rollback()
