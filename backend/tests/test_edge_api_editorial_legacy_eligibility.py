"""Legacy eligibility preserves the old aggregate without exposing source bodies."""

import json
import uuid

import pytest
from sqlalchemy import text

from tests import test_editorial_content_api as content


api = content.api
draft = content.draft
editorial = content.editorial


def _json(value):
    return json.loads(value) if isinstance(value, str) else value


@pytest.mark.asyncio
async def test_editorial_legacy_eligibility_matches_backend_and_role_gate(api, session, draft):
    topic, subtopic = (await session.execute(text("""select topic_id,subtopic_id
      from public.concepts where id=:id"""), {"id": draft[1]})).one()
    concept = uuid.uuid4()
    await session.execute(text("""insert into public.concepts
      (id,topic_id,subtopic_id,slug,title,summary,status)
      values(:id,:topic,:subtopic,:slug,'Legacy Lesson','Legacy summary','published')"""),
      {"id": concept, "topic": topic, "subtopic": subtopic,
       "slug": f"legacy-eligibility-{concept}"})
    complete_id = uuid.uuid4()
    curriculum = {"objective": "Explain a complete lesson without source fields.",
                  "difficulty": 2, "prerequisites": []}
    flashcard = {"front": "What is the key idea in this lesson?",
                 "back": "The key idea explains the lesson clearly."}
    mcqs = [{"question": f"Which answer captures idea {index}?",
             "options": ["The key idea", "A distraction", "A contradiction", "A random fact"],
             "correct_index": 0} for index in range(3)]
    body = {"title": "Complete Legacy Lesson",
            "summary": "A complete summary of the legacy lesson and its key idea.",
            "example": "A concrete example explains how the idea works in practice.",
            "curriculum": curriculum,
            "learning_package": {"flashcard": flashcard, "mcqs": mcqs}}
    await session.execute(text("""insert into public.concepts
      (id,topic_id,subtopic_id,slug,title,summary,example,status,content_version,
       curriculum,flashcard,mcqs)
      values(:id,:topic,:subtopic,:slug,:title,:summary,:example,'published',1,
        cast(:curriculum as jsonb),cast(:flashcard as jsonb),cast(:mcqs as jsonb))"""),
      {"id": complete_id, "topic": topic, "subtopic": subtopic,
       "slug": f"legacy-complete-{complete_id}", "title": body["title"],
       "summary": body["summary"], "example": body["example"],
       "curriculum": json.dumps(curriculum), "flashcard": json.dumps(flashcard),
       "mcqs": json.dumps(mcqs)})
    approval = await session.scalar(text("""insert into public.editorial_revision_events(
      concept_id,base_version,actor_id,registered_name,action,revision_body,
      source_snapshot,note,checklist_version,quality_review)
      values(:concept,1,:actor,'Legacy Owner','attested',cast(:body as jsonb),
        cast(:body as jsonb),'Verified the legacy lesson package.',1,'{}'::jsonb)
      returning id"""),
      {"concept": complete_id, "actor": api.owner.id, "body": json.dumps(body)})
    await session.execute(text("""insert into public.editorial_publications(
      concept_id,content_version,approval_id,snapshot)
      values(:concept,1,:approval,cast(:body as jsonb))"""),
      {"concept": complete_id, "approval": approval, "body": json.dumps(body)})
    await session.commit()
    read = text("""select public.edge_api_editorial_legacy_eligibility(
      :uid,:sid,:aal,:topic,:configured)""")
    args = {"uid": api.owner.id, "sid": api.owner.session_id, "aal": "aal2",
            "topic": topic, "configured": bool(api.settings.generation_enabled
              and api.settings.legacy_enrichment_enabled and api.settings.gemini_api_key
              and api.settings.gemini_model.startswith("gemini-3"))}
    expected = await api.client.get(
        f"{content.ROOT}/legacy-enrichment-eligibility/{topic}", headers=api.headers())
    assert expected.status_code == 200, expected.text
    result = _json(await session.scalar(read, args))
    assert result == expected.json()
    assert result["eligible_count"] == 1
    assert "source_body" not in result
    args["topic"] = uuid.uuid4()
    assert _json(await session.scalar(read, args))["error"] == "active_topic_not_found"
    args["topic"] = topic
    args["aal"] = "aal1"
    assert _json(await session.scalar(read, args))["error"] == "mfa_required"
    args["aal"] = "aal2"
    await session.execute(text("""update public.editorial_memberships
      set capabilities=array['review'] where user_id=:uid"""), args)
    assert _json(await session.scalar(read, args))["error"] == "permission"
    await session.execute(text("""update public.editorial_memberships
      set capabilities=array['request_generation'] where user_id=:uid"""), args)
    await session.execute(text("grant usage on schema public to service_role"))
    await session.execute(text("""grant select on public.topics,public.subtopics,
      public.concepts,public.editorial_publications,public.concept_revisions,
      public.editorial_legacy_batch_entries,public.editorial_legacy_batches
      to service_role"""))
    await session.execute(text("set local role service_role"))
    assert _json(await session.scalar(read, args))["eligible_count"] == 1
    await session.execute(text("reset role"))
    rights = (await session.execute(text("""select
      has_function_privilege('authenticated',
        'public.edge_api_editorial_legacy_eligibility(uuid,uuid,text,uuid,boolean)', 'EXECUTE'),
      has_function_privilege('service_role',
        'public.edge_api_editorial_legacy_eligibility(uuid,uuid,text,uuid,boolean)', 'EXECUTE')"""))).one()
    assert rights == (False, True)
