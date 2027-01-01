import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler } from './handler.ts';
import './avatar.test.mjs';

const userId = 'b5a94932-62e0-4780-91c7-af48b93e27ab';
const config = {
  supabaseUrl: 'https://one-concept.supabase.co',
  anonKey: 'public-anon-key',
  serviceRoleKey: 'private-service-key',
  allowedOrigins: ['https://review.example.com'],
};
const request = (path, init = {}) => new Request(`https://one-concept.supabase.co/functions/v1/api${path}`, init);
const editorialToken = (claims) => `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;

test('public browser links redirect to hosted pages without exposing credentials', async () => {
  const calls = [];
  const handler = createHandler(config, async (...args) => {
    calls.push(args);
    throw new Error('Public redirects must not use a service request');
  });
  for (const path of ['/confirmed', '/reset-password']) {
    const result = await handler(request(`${path}?code=one-time-code&type=recovery`));
    assert.equal(result.status, 302);
    assert.equal(result.headers.get('location'),
      'https://review.oneconcept.codingmoves.com/account/callback?code=one-time-code&type=recovery');
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(result.headers.get('content-type'), null);
    assert.equal(await result.text(), '');
  }
  const fragment = await handler(request('/confirmed#access_token=secret&type=signup'));
  assert.equal(fragment.headers.get('location'),
    'https://review.oneconcept.codingmoves.com/account/callback');
  assert.doesNotMatch(fragment.headers.get('location'), /secret|#/);
  const error = await handler(request('/confirmed?error=access_denied&error_description=Expired%20link'));
  assert.equal(error.headers.get('location'),
    'https://review.oneconcept.codingmoves.com/account/callback?error=access_denied&error_description=Expired%20link');
  const privacy = await handler(request('/privacy?ignored=1'));
  assert.equal(privacy.status, 302);
  assert.equal(privacy.headers.get('location'),
    'https://review.oneconcept.codingmoves.com/privacy');
  const deleteAccount = await handler(request('/delete-account?ignored=1'));
  assert.equal(deleteAccount.status, 302);
  assert.equal(deleteAccount.headers.get('location'),
    'https://review.oneconcept.codingmoves.com/delete-account');
  assert.equal(deleteAccount.headers.get('cache-control'), 'no-store');
  assert.equal(deleteAccount.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await handler(request('/delete-account', { method: 'POST' }))).status, 405);
  const rejected = await handler(request('/reset-password', { method: 'POST' }));
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get('allow'), 'GET');
  assert.deepEqual(await rejected.json(), { detail: 'Method Not Allowed' });
  assert.equal(calls.length, 0);
});

test('public browser links can override the first-party origin without leaking fragments', async () => {
  const site = 'https://one-concept-review.pages.dev';
  const handler = createHandler({ ...config, publicSiteUrl: site }, async () => {
    throw new Error('Public redirects must not use a service request');
  });
  const callback = await handler(request('/reset-password?code=one-time-code#access_token=secret'));
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), `${site}/account/callback?code=one-time-code&type=recovery`);
  assert.doesNotMatch(callback.headers.get('location'), /secret|#/);
  const privacy = await handler(request('/privacy'));
  assert.equal(privacy.headers.get('location'), `${site}/privacy`);
  const deleteAccount = await handler(request('/delete-account'));
  assert.equal(deleteAccount.headers.get('location'), `${site}/delete-account`);
  for (const invalid of [
    'http://review.oneconcept.codingmoves.com',
    `${site}/account`, `${site}/`, `${site}?next=evil`,
    'https://user:password@review.oneconcept.codingmoves.com',
  ]) {
    assert.throws(() => createHandler({ ...config, publicSiteUrl: invalid }),
      /PUBLIC_SITE_URL must be an exact HTTPS origin/);
  }
});

test('editorial correction request reaches the atomic job RPC with the receipt fingerprint', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const revisionId = 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272';
  const bearer = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const job = { id: 'af7b4908-fd86-445f-b7d0-7191398e29f2', status: 'pending', token: 'b'.repeat(64) };
  const handler = createHandler({ ...config, editorialEnabled: true, generationEnabled: true },
    async (url, init) => {
      calls.push({ url, init });
      return url.endsWith('/auth/v1/user') ? Response.json({ id: userId }) : Response.json(job);
    });
  const command = { request_id: 'af7b4908-fd86-445f-b7d0-7191398e29f2',
    note: 'Request a correction for the reviewed lesson.', expected_token: 'a'.repeat(64) };
  const route = `/v1/editorial/revisions/${revisionId}/generation-requests`;
  const result = await handler(request(route, { method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify(command) }));
  assert.equal(result.status, 202);
  assert.deepEqual(await result.json(), job);
  assert.match(calls.at(-1).url, /edge_api_editorial_revision_generation$/);
  const args = JSON.parse(calls.at(-1).init.body);
  assert.equal(args.p_revision_id, revisionId);
  assert.equal(args.p_enabled, true);
  assert.equal(args.p_fingerprint.length, 64);
  assert.equal((await handler(request(route, { method: 'GET',
    headers: { authorization: `Bearer ${bearer}` } }))).status, 405);
});

test('editorial concept actions validate quality and delegate audited mutations', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const conceptId = 'af7b4908-fd86-445f-b7d0-7191398e29f2';
  const bearer = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const expected = { concept_id: conceptId, status: 'archived',
    content_version: 1, token: 'b'.repeat(64) };
  const handler = createHandler({ ...config, editorialEnabled: true },
    async (url, init) => {
      calls.push({ url, init });
      return url.endsWith('/auth/v1/user') ? Response.json({ id: userId })
        : Response.json(expected);
    });
  const route = `/v1/editorial/concepts/${conceptId}/actions`;
  const headers = { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' };
  const command = { request_id: 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272',
    note: 'Retire the superseded lesson with an audit note.',
    expected_token: 'a'.repeat(64), action: 'retire' };
  const result = await handler(request(route, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), expected);
  assert.match(calls.at(-1).url, /edge_api_editorial_concept_action$/);
  const args = JSON.parse(calls.at(-1).init.body);
  assert.equal(args.p_action, 'retire');
  assert.equal(args.p_quality, null);
  assert.equal(args.p_fingerprint.length, 64);
  const incomplete = await handler(request(route, { method: 'POST', headers,
    body: JSON.stringify({ ...command, action: 'attest', quality: {} }) }));
  assert.equal(incomplete.status, 422);
  assert.equal((await handler(request(route, { method: 'GET', headers }))).status, 405);
});

test('editorial commands accept a valid 4,000-character Unicode audit note', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const conceptId = 'af7b4908-fd86-445f-b7d0-7191398e29f2';
  const bearer = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, init });
    return Response.json({ concept_id: conceptId, status: 'draft' });
  });
  const route = `/v1/editorial/concepts/${conceptId}/actions`;
  const headers = { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' };
  const note = '🧪'.repeat(4000);
  const command = { request_id: 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272',
    note, expected_token: 'a'.repeat(64), action: 'comment' };
  assert.ok(new TextEncoder().encode(JSON.stringify(command)).length > 4096);
  const accepted = await handler(request(route, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(accepted.status, 200);
  assert.match(calls.at(-1).url, /edge_api_editorial_concept_action$/);
  assert.equal(JSON.parse(calls.at(-1).init.body).p_note, note);
  const oversized = await handler(request(route, { method: 'POST', headers,
    body: JSON.stringify({ ...command, filler: 'x'.repeat(65536) }) }));
  assert.equal(oversized.status, 413);
  assert.equal(calls.length, 1);
});

test('attestation retry can replay its receipt after concept content changes', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const conceptId = 'af7b4908-fd86-445f-b7d0-7191398e29f2';
  const bearer = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const oldReceipt = { concept_id: conceptId, status: 'published',
    content_version: 1, token: 'b'.repeat(64) };
  const handler = createHandler({ ...config, editorialEnabled: true },
    async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('edge_api_editorial_concept_detail_source')) {
        return Response.json({ error: 'concept_not_found' });
      }
      return Response.json(oldReceipt);
    });
  const quality = Object.fromEntries([
    'factual_accuracy', 'usefulness', 'clarity', 'topic_subtopic_accuracy',
    'example_quality', 'flashcard_quality', 'mcq_quality', 'references_checked',
  ].map(key => [key, true]));
  quality.sensitive_topic_handling = 'reviewed';
  const result = await handler(request(`/v1/editorial/concepts/${conceptId}/actions`, {
    method: 'POST', headers: { authorization: `Bearer ${bearer}`,
      'content-type': 'application/json' },
    body: JSON.stringify({ request_id: 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272',
      note: 'Authenticated attestation for the legacy lesson.',
      expected_token: 'a'.repeat(64), action: 'attest', quality }),
  }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), oldReceipt);
  assert.equal(JSON.parse(calls.at(-1).init.body).p_body_valid, false);
});

test('revision actions pass versioned decisions and complete quality through one RPC', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const revisionId = 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272';
  const bearer = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const resultBody = { revision_id: revisionId, status: 'pending_review',
    token: 'b'.repeat(64), published_version: null, generation_status: null };
  const handler = createHandler({ ...config, editorialEnabled: true,
    generationEnabled: true, providerConfigured: true },
    async (url, init) => {
      calls.push({ url, init });
      return url.endsWith('/auth/v1/user') ? Response.json({ id: userId })
        : Response.json(resultBody);
    });
  const route = `/v1/editorial/revisions/${revisionId}/actions`;
  const headers = { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' };
  const command = { request_id: 'af7b4908-fd86-445f-b7d0-7191398e29f2',
    note: 'Submit this complete revision to a reviewer.',
    expected_token: 'a'.repeat(64), action: 'comment' };
  const response = await handler(request(route, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), resultBody);
  assert.match(calls.at(-1).url, /edge_api_editorial_revision_action$/);
  const args = JSON.parse(calls.at(-1).init.body);
  assert.equal(args.p_action, 'comment');
  assert.equal(args.p_quality, null);
  assert.equal(args.p_body_valid, true);
  assert.equal(args.p_generation_enabled, true);
  assert.equal(args.p_fingerprint.length, 64);
  const invalid = await handler(request(route, { method: 'POST', headers,
    body: JSON.stringify({ ...command, action: 'approved', quality: {} }) }));
  assert.equal(invalid.status, 422);
  assert.equal((await handler(request(route, { method: 'GET', headers }))).status, 405);
});

test('revision changes cannot queue an AI correction without a runnable worker', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const revisionId = 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true,
    generationEnabled: true, providerConfigured: false }, async (url, init) => {
    calls.push({ url, init });
    return url.endsWith('/auth/v1/user') ? Response.json({ id: userId })
      : Response.json({ status: 'changes_requested', token: 'b'.repeat(64) });
  });
  const response = await handler(request(`/v1/editorial/revisions/${revisionId}/actions`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: 'af7b4908-fd86-445f-b7d0-7191398e29f2',
      note: 'The cited reference needs a stable publisher link.',
      expected_token: 'a'.repeat(64), action: 'changes_requested' }),
  }));
  assert.equal(response.status, 200);
  const args = JSON.parse(calls.at(-1).init.body);
  assert.equal(args.p_generation_enabled, false);
});

test('editorial concept detail exposes a versioned preview without raw snapshots', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const conceptId = 'af7b4908-fd86-445f-b7d0-7191398e29f2';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const snapshot = { title: 'Valid lesson' };
  const raw = {
    id: conceptId, slug: 'valid-lesson', status: 'draft', content_version: 0,
    title: 'Valid lesson', summary: 'A'.repeat(110), example: 'B'.repeat(45),
    curriculum: { objective: 'Explain a useful and distinct lesson objective.',
      difficulty: 1, prerequisites: [], references: [{ title: 'Documentation',
        url: 'https://example.com/reference' }] },
    flashcard: { front: 'What is the important lesson?', back: 'It is the clear answer to the question.' },
    mcqs: [1, 2, 3].map(i => ({ question: `Which answer is correct for question ${i}?`,
      options: [`Answer ${i} A`, `Answer ${i} B`, `Answer ${i} C`, `Answer ${i} D`],
      correct_index: 0 })),
    subtopic_slug: 'foundations', topic_active: true, subtopic_active: true,
    snapshot, legacy_snapshot: null, provenance: null,
  };
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    return url.endsWith('/auth/v1/user') ? Response.json({ id: userId }) : Response.json(raw);
  });
  const result = await handler(request(`/v1/editorial/concepts/${conceptId}`, {
    headers: { authorization: `Bearer ${token}` },
  }));
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.validation.valid, true);
  assert.equal(body.id, conceptId);
  assert.equal(body.snapshot, undefined);
  assert.equal(body.legacy_snapshot, undefined);
  assert.deepEqual(body.source_links, [{ title: 'Documentation', url: 'https://example.com/reference' }]);
  const canonical = '{"snapshot":{"title":"Valid lesson"},"status":"draft","subtopic_active":true,"subtopic_slug":"foundations","topic_active":true}';
  assert.equal(body.token, createHash('sha256').update(canonical).digest('hex'));
  assert.match(calls.at(-1).url, /edge_api_editorial_concept_detail_source$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2', p_concept_id: conceptId,
  });
  raw.mcqs[0].options = ['Same answer', 'Same answer', 'Different', 'Another'];
  const malformed = await handler(request(`/v1/editorial/concepts/${conceptId}`, {
    headers: { authorization: `Bearer ${token}` },
  }));
  assert.equal((await malformed.json()).validation.valid, false);
  raw.error = 'permission';
  const denied = await handler(request(`/v1/editorial/concepts/${conceptId}`, {
    headers: { authorization: `Bearer ${token}` },
  }));
  assert.equal(denied.status, 403);
});

test('editorial revision detail keeps a private versioned diff and stale warning', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const revisionId = 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const body = {
    title: 'Updated lesson', summary: 'S'.repeat(110), example: 'E'.repeat(45),
    subtopic_slug: 'foundations', model: null, prompt_version: null,
    curriculum: { objective: 'Explain one safe and distinct revision objective.',
      difficulty: 1, prerequisites: [], references: [{ title: 'Documentation',
        url: 'https://example.com/reference' }] },
    learning_package: { flashcard: {
      front: 'What is the updated important lesson?', back: 'It is the clear new answer to the question.',
    }, mcqs: [1, 2, 3].map(i => ({ question: `Which revision answer is correct ${i}?`,
      options: [`Choice ${i} A`, `Choice ${i} B`, `Choice ${i} C`, `Choice ${i} D`],
      correct_index: 0 })) },
  };
  const raw = { revision: { id: revisionId, concept_id: userId, status: 'draft',
    base_version: 1, body, assigned_to: null, review_due_at: null },
  content_version: 1, concept_status: 'published', topic_active: true,
  subtopic_active: true, subtopic_slug: 'foundations', source_snapshot: { title: 'Old lesson' },
  source_body: { ...body, title: 'Old lesson' }, base_snapshot: null, approved_by: null };
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/edge_api_editorial_revision_action')) {
      const args = JSON.parse(init.body);
      return args.p_body_valid
        ? Response.json({ status: 'published' })
        : Response.json({ error: 'review_conflict',
          message: 'Approval requires a valid lesson body' });
    }
    return Response.json(raw);
  });
  const route = `/v1/editorial/revisions/${revisionId}`;
  const headers = { authorization: `Bearer ${token}` };
  const result = await handler(request(route, { headers }));
  assert.equal(result.status, 200);
  const view = await result.json();
  assert.equal(view.validation.valid, true);
  assert.equal(view.token.length, 64);
  assert.deepEqual(view.diff, [{ field: 'title', before: 'Old lesson', after: 'Updated lesson' }]);
  assert.equal(view.source_snapshot, undefined);
  body.curriculum.references[0].url =
    'https://VERTEXAISEARCH.CLOUD.GOOGLE.COM./grounding-api-redirect/temporary';
  raw.revision.status = 'pending_review';
  const temporary = await handler(request(route, { headers }));
  const temporaryView = await temporary.json();
  assert.equal(temporaryView.validation.valid, false);
  assert.equal(temporaryView.validation.errors[0].field, 'curriculum.references.0.url');
  assert.match(temporaryView.validation.errors[0].message, /temporary Google grounding redirects/);
  const quality = Object.fromEntries([
    'factual_accuracy', 'usefulness', 'clarity', 'topic_subtopic_accuracy',
    'example_quality', 'flashcard_quality', 'mcq_quality', 'references_checked',
  ].map(key => [key, true]));
  quality.sensitive_topic_handling = 'reviewed';
  const approval = await handler(request(`${route}/actions`, { method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: 'af7b4908-fd86-445f-b7d0-7191398e29f2',
      note: 'Replace the temporary citation before publication.',
      expected_token: temporaryView.token, action: 'approve_and_publish', quality }),
  }));
  assert.equal(approval.status, 409);
  assert.deepEqual(await approval.json(), {
    detail: { code: 'review_conflict', message: 'Approval requires a valid lesson body' },
  });
  const actionArgs = JSON.parse(calls.at(-1).init.body);
  assert.equal(actionArgs.p_action, 'approve_and_publish');
  assert.equal(actionArgs.p_body_valid, false);
  raw.content_version = 2;
  const stale = await handler(request(route, { headers }));
  assert.equal((await stale.json()).validation.errors.at(-1).field, 'base_version');
});

test('staging a revision normalizes the lesson and delegates the atomic receipt to SQL', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const conceptId = 'af7b4908-fd86-445f-b7d0-7191398e29f2';
  const revisionId = 'f285ee8a-0bdd-4a94-ac16-ce96c9c3a272';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const command = { request_id: revisionId, note: ' Stage the corrected learning package. ',
    expected_token: 'a'.repeat(64), body: {
      title: ' Updated lesson ', summary: 'S'.repeat(110), example: 'E'.repeat(45),
      subtopic_slug: 'foundations', curriculum: {
        objective: 'Explain one safe and distinct revision objective.',
        difficulty: 1, references: [{ title: ' Documentation ', url: 'https://example.com' }],
      },
      learning_package: { flashcard: {
        front: 'What is the updated important lesson?', back: 'It is the clear new answer to the question.',
      }, mcqs: [1, 2, 3].map(i => ({ question: `Which revision answer is correct ${i}?`,
        options: [`Choice ${i} A`, `Choice ${i} B`, `Choice ${i} C`, `Choice ${i} D`],
        correct_index: 0 })) },
    } };
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    return url.endsWith('/auth/v1/user') ? Response.json({ id: userId })
      : Response.json({ revision_id: revisionId, status: 'draft', token: 'b'.repeat(64) });
  });
  const path = `/v1/editorial/concepts/${conceptId}/revisions`;
  const result = await handler(request(path, { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(command) }));
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), {
    revision_id: revisionId, status: 'draft', token: 'b'.repeat(64),
  });
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /edge_api_editorial_stage_revision$/);
  const args = JSON.parse(calls[1].init.body);
  assert.equal(args.p_user_id, userId);
  assert.equal(args.p_session_id, sessionId);
  assert.equal(args.p_note, 'Stage the corrected learning package.');
  assert.equal(args.p_expected_token, command.expected_token);
  assert.equal(args.p_body.title, 'Updated lesson');
  assert.deepEqual(args.p_body.curriculum.prerequisites, []);
  assert.equal(args.p_body.curriculum.references[0].url, 'https://example.com/');
  assert.match(args.p_fingerprint, /^[a-f0-9]{64}$/);
});

test('health probes the database and sets exact-origin CORS', async () => {
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    return Response.json({ status: 'ok', database: 'reachable' });
  });
  const result = await handler(request('/health', { headers: { origin: 'https://review.example.com' } }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { status: 'ok', database: 'reachable' });
  assert.equal(result.headers.get('access-control-allow-origin'), 'https://review.example.com');
  assert.equal(result.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/rest\/v1\/rpc\/edge_api_health$/);
  assert.equal(calls[0].init.headers.apikey, config.serviceRoleKey);
});

test('an unapproved browser origin never reaches Supabase', async () => {
  const handler = createHandler(config, () => { throw Error('must not fetch'); });
  const result = await handler(request('/health', { headers: { origin: 'https://evil.example' } }));
  assert.equal(result.status, 403);
  assert.equal(result.headers.get('access-control-allow-origin'), null);
});

test('preflight uses an exact allowed origin', async () => {
  const handler = createHandler(config, () => { throw Error('must not fetch'); });
  const result = await handler(request('/v1/topics', { method: 'OPTIONS', headers: { origin: 'https://review.example.com' } }));
  assert.equal(result.status, 204);
  assert.match(result.headers.get('access-control-allow-headers'), /authorization/);
});

test('topics requires Auth verification and passes only its returned user ID to the service RPC', async () => {
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json([{ id: 'topic-1', slug: 'software-engineering', following: true }]);
  });
  const missing = await handler(request('/v1/topics'));
  assert.equal(missing.status, 401);
  assert.deepEqual(await missing.json(), { detail: 'Missing bearer token' });
  assert.equal(missing.headers.get('www-authenticate'), 'Bearer');
  assert.equal(calls.length, 0);
  const result = await handler(request('/v1/topics', { headers: { authorization: 'Bearer user-access-token' } }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), [{ id: 'topic-1', slug: 'software-engineering', following: true }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.apikey, config.anonKey);
  assert.equal(calls[0].init.headers.authorization, 'Bearer user-access-token');
  assert.equal(calls[1].init.headers.apikey, config.serviceRoleKey);
  assert.deepEqual(JSON.parse(calls[1].init.body), { p_user_id: userId });
});

test('verified accounts share a server rate budget before private routes run', async () => {
  const calls = [];
  let retry = 0;
  const handler = createHandler({ ...config, rateLimit: {
    readsPerMinute: 120, writesPerMinute: 60,
  } }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/edge_api_request_retry_after')) return Response.json(retry);
    return Response.json([]);
  });
  const headers = { authorization: 'Bearer user-access-token' };
  const accepted = await handler(request('/v1/topics', { headers }));
  assert.equal(accepted.status, 200);
  assert.match(calls[1].url, /edge_api_request_retry_after$/);
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    p_user_id: userId, p_method: 'GET', p_read_limit: 120, p_write_limit: 60,
  });
  assert.match(calls[2].url, /edge_api_topics$/);
  retry = 15;
  calls.length = 0;
  const denied = await handler(request('/v1/topics', { headers }));
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('retry-after'), '15');
  assert.deepEqual(await denied.json(), {
    detail: { code: 'rate_limited', retry_after_seconds: 15 },
  });
  assert.equal(calls.length, 2);
  calls.length = 0;
  assert.equal((await handler(request('/v1/topics'))).status, 401);
  assert.equal(calls.length, 0);
});

test('editorial me rechecks an Auth-verified session and server membership', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal1' });
  const calls = [];
  let payload = { member: { user_id: userId, require_mfa: true },
    onboarding_required: false, name_approval_pending: false, mfa_required: true };
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  };
  const disabled = createHandler(config, fetcher);
  assert.equal((await disabled(request('/v1/editorial/me', {
    headers: { authorization: `Bearer ${token}` },
  }))).status, 503);
  assert.equal(calls.length, 1);
  const handler = createHandler({ ...config, editorialEnabled: true }, fetcher);
  assert.equal((await handler(request('/v1/editorial/me'))).status, 401);
  const wrongSub = editorialToken({ sub: 'a5a94932-62e0-4780-91c7-af48b93e27ab', session_id: sessionId });
  assert.equal((await handler(request('/v1/editorial/me', {
    headers: { authorization: `Bearer ${wrongSub}` },
  }))).status, 401);
  const result = await handler(request('/v1/editorial/me', { headers: { authorization: `Bearer ${token}` } }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_me$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
  });
  payload = { error: 'session_required' };
  assert.equal((await handler(request('/v1/editorial/me', {
    headers: { authorization: `Bearer ${token}` },
  }))).status, 401);
  payload = { error: 'unavailable' };
  assert.equal((await handler(request('/v1/editorial/me', {
    headers: { authorization: `Bearer ${token}` },
  }))).status, 403);
});

test('editorial reviewer pages pass a current session and enforce private pagination', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [{ user_id: userId, status: 'active' }], next_cursor: null };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await handler(request('/v1/editorial/reviewers?limit=101', { headers }))).status, 422);
  assert.equal(calls.length, 1);
  const result = await handler(request(`/v1/editorial/reviewers?cursor=${sessionId}&limit=12`, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_reviewers$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2', p_cursor: sessionId, p_limit: 12,
  });
  payload = { error: 'mfa_required' };
  const denied = await handler(request('/v1/editorial/reviewers', { headers }));
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  assert.equal(denied.headers.get('x-content-type-options'), 'nosniff');
});

test('editorial taxonomy requires a current session and validates its bounded page', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [{ id: sessionId, name: 'Core', topic_name: 'Software' }], next_cursor: null };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await handler(request('/v1/editorial/taxonomy'))).status, 401);
  assert.equal((await handler(request('/v1/editorial/taxonomy?limit=101', { headers }))).status, 422);
  assert.equal((await handler(request('/v1/editorial/taxonomy?cursor=bad', { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(`/v1/editorial/taxonomy?cursor=${sessionId}&limit=1`, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_taxonomy$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2', p_cursor: sessionId, p_limit: 1,
  });
  await handler(request('/v1/editorial/taxonomy', { headers }));
  assert.equal(JSON.parse(calls.at(-1).init.body).p_limit, 100);
  payload = { error: 'permission' };
  assert.equal((await handler(request('/v1/editorial/taxonomy', { headers }))).status, 403);
  assert.equal((await handler(request('/v1/editorial/taxonomy', { method: 'POST', headers }))).status, 405);
});

test('editorial activity passes only validated owner filters to the private RPC', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const topicId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [{ id: sessionId, action: 'comment' }], next_cursor: null };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await handler(request('/v1/editorial/activity'))).status, 401);
  for (const query of ['limit=0', 'limit=101', 'cursor=bad', 'topic_id=bad']) {
    assert.equal((await handler(request(`/v1/editorial/activity?${query}`, { headers }))).status, 422);
  }
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(`/v1/editorial/activity?cursor=${sessionId}&topic_id=${topicId}&limit=1`, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_activity$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_cursor: sessionId, p_topic_id: topicId, p_limit: 1,
  });
  await handler(request('/v1/editorial/activity', { headers }));
  assert.equal(JSON.parse(calls.at(-1).init.body).p_limit, 25);
  payload = { error: 'mfa_required' };
  assert.equal((await handler(request('/v1/editorial/activity', { headers }))).status, 403);
  assert.equal((await handler(request('/v1/editorial/activity', { method: 'POST', headers }))).status, 405);
});

test('editorial legacy batch entries require review access and a valid batch ID', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const batchId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [{ id: batchId, title: 'Reviewed lesson', status: 'queued' }] };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = `/v1/editorial/legacy-enrichment-batches/${batchId}/entries`;
  assert.equal((await handler(request(path))).status, 401);
  assert.equal((await handler(request('/v1/editorial/legacy-enrichment-batches/bad/entries', { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_legacy_entries$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2', p_batch_id: batchId,
  });
  payload = { error: 'batch_not_found' };
  assert.equal((await handler(request(path, { headers }))).status, 404);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('editorial queue validates private filters and forwards all three views', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const topicId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [{ id: topicId, status: 'draft' }], total: 1, next_cursor: null };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await handler(request('/v1/editorial/queue'))).status, 401);
  for (const query of ['kind=wrong', 'status=wrong', 'topic_id=bad', 'assignee_id=bad',
    'subtopic_id=bad', 'urgency=wrong', 'cursor=bad', 'limit=101',
    `search=${'x'.repeat(121)}`]) {
    assert.equal((await handler(request(`/v1/editorial/queue?${query}`, { headers }))).status, 422);
  }
  assert.equal((await handler(request('/v1/editorial/queue?kind=legacy&status=draft', { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(`/v1/editorial/queue?kind=revisions&topic_id=${topicId}&status=draft&limit=1&search=lesson`, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_queue$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_cursor: null, p_limit: 1, p_kind: 'revisions', p_status: 'draft',
    p_topic_id: topicId, p_assignee_id: null, p_subtopic_id: null,
    p_urgency: null, p_search: 'lesson',
  });
  await handler(request('/v1/editorial/queue?kind=published', { headers }));
  assert.equal(JSON.parse(calls.at(-1).init.body).p_kind, 'published');
  payload = { error: 'permission' };
  assert.equal((await handler(request('/v1/editorial/queue', { headers }))).status, 403);
  assert.equal((await handler(request('/v1/editorial/queue', { method: 'POST', headers }))).status, 405);
});

test('editorial revision history validates concept and cursor before private reads', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const conceptId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [{ id: conceptId, base_version: 1 }], next_cursor: null };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = `/v1/editorial/concepts/${conceptId}/revisions`;
  assert.equal((await handler(request(path))).status, 401);
  assert.equal((await handler(request('/v1/editorial/concepts/bad/revisions', { headers }))).status, 422);
  assert.equal((await handler(request(`${path}?cursor=bad`, { headers }))).status, 422);
  assert.equal((await handler(request(`${path}?limit=101`, { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(`${path}?cursor=${sessionId}&limit=1`, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_revision_history$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_concept_id: conceptId, p_cursor: sessionId, p_limit: 1,
  });
  payload = { error: 'concept_not_found' };
  assert.equal((await handler(request(path, { headers }))).status, 404);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 422);
});

test('editorial generation jobs return only validated private pages and detail', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const jobId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [{ id: jobId, status: 'pending' }], next_cursor: null };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await handler(request('/v1/editorial/generation-jobs'))).status, 401);
  for (const query of ['status=unknown', 'topic_id=bad', 'concept_id=bad',
    'cursor=bad', 'limit=101']) {
    assert.equal((await handler(request(`/v1/editorial/generation-jobs?${query}`, { headers }))).status, 422);
  }
  assert.equal((await handler(request('/v1/editorial/generation-jobs/bad', { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(`/v1/editorial/generation-jobs?status=pending&topic_id=${jobId}&concept_id=${jobId}&cursor=${jobId}&limit=1`, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_generation_jobs$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_cursor: jobId, p_limit: 1, p_status: 'pending',
    p_topic_id: jobId, p_concept_id: jobId,
  });
  payload = { id: jobId, token: 'a'.repeat(64) };
  const detail = await handler(request(`/v1/editorial/generation-jobs/${jobId}`, { headers }));
  assert.equal(detail.status, 200);
  assert.deepEqual(await detail.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_generation_job$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2', p_job_id: jobId,
  });
  payload = { error: 'job_not_found' };
  assert.equal((await handler(request(`/v1/editorial/generation-jobs/${jobId}`, { headers }))).status, 404);
  assert.equal((await handler(request('/v1/editorial/generation-jobs', { method: 'POST', headers }))).status, 405);
});

test('generation cancellation sends a Python-compatible receipt fingerprint and handles replay errors', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const jobId = '00000000-0000-4000-8000-000000000003';
  const requestId = '00000000-0000-4000-8000-000000000004';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { id: jobId, status: 'cancelled', token: 'b'.repeat(64) };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const path = `/v1/editorial/generation-jobs/${jobId}/cancel`;
  const command = { request_id: requestId, note: 'Please cancel this job 🧪',
    expected_token: 'a'.repeat(64) };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ ...command, extra: true }) }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_cancel_generation_job$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_job_id: jobId, p_request_id: requestId, p_note: command.note,
    p_expected_token: command.expected_token,
    p_fingerprint: '7065f1839e036463c1065a9c5e6368356ab2047a43e49673c34ee419e5726c75',
  });
  payload = { error: 'stale_revision' };
  const stale = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(stale.status, 409);
  assert.deepEqual((await stale.json()).detail, { code: 'stale_revision',
    message: 'Content or review state changed. Reload before acting.' });
  payload = { error: 'receipt_conflict' };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }))).status, 409);
});

test('editorial generation supply uses verified role and bounded configuration values', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const topicId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { topic_id: topicId, published: 12, review_load: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true,
    minPoolPerTopic: 18, contentReviewBacklogLimit: 30,
    generationEnabled: true, futureRefillEnabled: true, providerConfigured: true,
  }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = `/v1/editorial/generation-supply/${topicId}`;
  assert.equal((await handler(request(path))).status, 401);
  assert.equal((await handler(request('/v1/editorial/generation-supply/bad', { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_generation_supply$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_topic_id: topicId, p_floor: 18, p_review_capacity: 30,
    p_generation_enabled: true, p_provider_configured: true,
  });
  payload = { error: 'topic_not_found' };
  assert.equal((await handler(request(path, { headers }))).status, 404);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('editorial legacy eligibility checks role and passes only configuration state', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const topicId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { eligible_count: 3, active_batch_id: null, configured: true };
  const handler = createHandler({ ...config, editorialEnabled: true,
    generationEnabled: true, legacyEnrichmentEnabled: true,
    providerConfigured: true, geminiModel: 'gemini-3.1-flash-lite',
  }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = `/v1/editorial/legacy-enrichment-eligibility/${topicId}`;
  assert.equal((await handler(request(path))).status, 401);
  assert.equal((await handler(request('/v1/editorial/legacy-enrichment-eligibility/bad', { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_legacy_eligibility$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_topic_id: topicId, p_configured: true,
  });
  payload = { error: 'active_topic_not_found' };
  assert.equal((await handler(request(path, { headers }))).status, 404);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('editorial timeline decodes opaque cursors without changing timestamp precision', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const conceptId = '00000000-0000-4000-8000-000000000003';
  const eventId = '00000000-0000-4000-8000-000000000004';
  const afterAt = '2026-10-17T08:00:00.123456+00:00';
  const cursor = Buffer.from(JSON.stringify([afterAt, `w:${eventId}`])).toString('base64url');
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { items: [], next_cursor: null };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = `/v1/editorial/concepts/${conceptId}/timeline`;
  assert.equal((await handler(request(path))).status, 401);
  assert.equal((await handler(request('/v1/editorial/concepts/bad/timeline', { headers }))).status, 422);
  assert.equal((await handler(request(`${path}?cursor=bad`, { headers }))).status, 422);
  const impossible = Buffer.from(JSON.stringify(['2026-02-30T08:00:00+00:00', `w:${eventId}`])).toString('base64url');
  assert.equal((await handler(request(`${path}?cursor=${impossible}`, { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  assert.equal((await handler(request(`${path}?cursor=${cursor}&limit=1`, { headers }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_concept_timeline$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_concept_id: conceptId, p_after_at: afterAt, p_after_key: `w:${eventId}`, p_limit: 1,
  });
  payload = { error: 'concept_not_found' };
  assert.equal((await handler(request(path, { headers }))).status, 404);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('editorial legacy batch list validates its optional subject filter', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const topicId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json({ items: [] });
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = '/v1/editorial/legacy-enrichment-batches';
  assert.equal((await handler(request(`${path}?topic_id=bad`, { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  assert.equal((await handler(request(`${path}?topic_id=${topicId}`, { headers }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_legacy_batches$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2', p_topic_id: topicId,
  });
  assert.equal((await handler(request(path, { method: 'DELETE', headers }))).status, 405);
});

test('legacy batch creation validates quota and sends a Python-compatible receipt', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const topicId = '00000000-0000-4000-8000-000000000003';
  const requestId = '00000000-0000-4000-8000-000000000004';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { id: requestId, status: 'queued' };
  const handler = createHandler({ ...config, editorialEnabled: true,
    generationEnabled: true, legacyEnrichmentEnabled: true,
    providerConfigured: true, geminiModel: 'gemini-3.1-flash-lite' }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = '/v1/editorial/legacy-enrichment-batches';
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const command = { request_id: requestId, note: 'Create the batch 🧪 for review',
    topic_id: topicId, name: 'legacy-one', quota_limit: 2 };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ ...command, quota_limit: 0 }) }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_create_legacy_batch$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_topic_id: topicId, p_request_id: requestId, p_note: command.note,
    p_name: 'legacy-one', p_quota_limit: 2, p_model: 'gemini-3.1-flash-lite',
    p_configured: true,
    p_fingerprint: '878ce75f7fd692e0fc78121bf33170fe62bf5ac82693aa76bc45632b02c3caeb',
  });
  payload = { error: 'review_conflict', message: 'Quota limit is below this subject’s eligible lesson count' };
  const denied = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(denied.status, 409);
  assert.deepEqual((await denied.json()).detail, { code: 'review_conflict',
    message: payload.message });
});

test('generation requests validate demand and send a Python-compatible receipt', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const topicId = '00000000-0000-4000-8000-000000000003';
  const requestId = '00000000-0000-4000-8000-000000000004';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { event_id: requestId, status: 'demand_recorded', target: 3 };
  const handler = createHandler({ ...config, editorialEnabled: true,
    generationEnabled: true, futureRefillEnabled: true,
    contentReviewBacklogLimit: 25, contentGenerationBatch: 5,
    contentActiveDays: 90 }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = '/v1/editorial/generation-requests';
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const command = { request_id: requestId,
    note: 'Generate a lesson 🧪 after review', topic_id: topicId, count: 2 };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ ...command, count: 11 }) }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(result.status, 202);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_request_generation$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_topic_id: topicId, p_request_id: requestId, p_note: command.note,
    p_count: 2, p_enabled: true, p_review_limit: 25, p_batch_limit: 5,
    p_active_days: 90,
    p_fingerprint: '6bd69eb325c4ef888aa8165ab5736d0bb1275fa247a44d35882e97e6108b58ed',
  });
  payload = { error: 'generation_disabled' };
  const disabled = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(disabled.status, 409);
});

test('legacy batch actions keep version, action, and Python-compatible receipt identity', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const batchId = '00000000-0000-4000-8000-000000000003';
  const requestId = '00000000-0000-4000-8000-000000000004';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { id: batchId, status: 'paused', token: 'b'.repeat(64) };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = `/v1/editorial/legacy-enrichment-batches/${batchId}/actions`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const command = { request_id: requestId, note: 'Pause batch 🧪 for review',
    expected_token: 'a'.repeat(64), action: 'pause' };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ ...command, action: 'unknown' }) }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_legacy_batch_action$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_batch_id: batchId, p_request_id: requestId, p_note: command.note,
    p_expected_token: command.expected_token, p_action: 'pause',
    p_fingerprint: '9668131f5b85a3646682c5b2c527c9eaca66b66992013ad57fe757fe1ae02451',
  });
  payload = { error: 'review_conflict', message: 'This batch cannot make that transition' };
  const denied = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify(command) }));
  assert.equal(denied.status, 409);
  assert.deepEqual((await denied.json()).detail, { code: 'review_conflict',
    message: 'This batch cannot make that transition' });
});

test('editorial notification policy requires bounded versioned owner input', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { singleton: true, version: 2, deadline_hours: 48,
    reminder_hours: 24, max_reminders: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = '/v1/editorial/notifications/policy';
  assert.equal((await handler(request(path, { headers }))).status, 405);
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, deadline_hours: 0, reminder_hours: 24, max_reminders: 2 }) }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, deadline_hours: 48, reminder_hours: 24, max_reminders: 2 }) }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_notification_policy$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_expected_version: 1, p_deadline_hours: 48,
    p_reminder_hours: 24, p_max_reminders: 2,
  });
  payload = { error: 'policy_conflict' };
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, deadline_hours: 48, reminder_hours: 24, max_reminders: 2 }) }))).status, 409);
});

test('editorial notifications overview passes only status flags and bounded page input', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const cursor = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true,
    editorialEmailEnabled: true, editorialEmailDashboardUrl: 'https://review.example.com',
    editorialEmailSenderConfigured: true, editorialEmailTestRecipientsConfigured: true,
    editorialEmailDailyCap: 40, environment: 'staging' }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json({ items: [], policy: {}, setup_status: 'ready' });
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = '/v1/editorial/notifications';
  assert.equal((await handler(request(`${path}?cursor=bad`, { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  assert.equal((await handler(request(`${path}?cursor=${cursor}&limit=1`, { headers }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_notifications_overview$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_cursor: cursor, p_limit: 1, p_setup_status: 'ready', p_daily_cap: 40,
  });
  assert.equal((await handler(request(path, { method: 'PATCH', headers }))).status, 405);
});

test('editorial notification retry sends one version and no sender secrets', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const batchId = '00000000-0000-4000-8000-000000000003';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { status: 'pending' };
  const handler = createHandler({ ...config, editorialEnabled: true,
    editorialEmailEnabled: true, editorialEmailDashboardUrl: 'https://review.example.com',
    editorialEmailSenderConfigured: true, editorialEmailTestRecipientsConfigured: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = `/v1/editorial/notifications/${batchId}/retry`;
  assert.equal((await handler(request(path, { headers }))).status, 405);
  assert.equal((await handler(request('/v1/editorial/notifications/bad/retry', {
    method: 'POST', headers, body: JSON.stringify({ expected_version: 1 }),
  }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  assert.equal((await handler(request(path, {
    method: 'POST', headers, body: JSON.stringify({ expected_version: 1 }),
  }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_notification_retry$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_batch_id: batchId, p_expected_version: 1, p_setup_status: 'ready',
  });
  payload = { error: 'delivery_conflict' };
  assert.equal((await handler(request(path, {
    method: 'POST', headers, body: JSON.stringify({ expected_version: 1 }),
  }))).status, 409);
});

test('owner operations passes server configuration flags to a private aggregate', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true,
    environment: 'staging', ownerTelemetryEnabled: false,
    generationEnabled: true, futureRefillEnabled: false,
    legacyEnrichmentEnabled: false, editorialAutoCorrectionEnabled: true,
    editorialEmailEnabled: false, generationDailyCallCap: 200 }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json({ api: 'reachable', database: 'reachable', workers: [] });
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = '/v1/editorial/owner/operations';
  assert.equal((await handler(request(path))).status, 401);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
  assert.equal((await handler(request(path, { headers }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_owner_operations$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_environment: 'staging', p_telemetry_enabled: false,
    p_generation_enabled: true, p_future_refill_enabled: false,
    p_legacy_enrichment_enabled: false, p_auto_correction_enabled: true,
    p_email_enabled: false, p_generation_daily_cap: 200,
  });
});

test('owner overview accepts only calendar dates and current session identity', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { metrics: {}, trend: [] };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = '/v1/editorial/owner/overview';
  assert.equal((await handler(request(`${path}?start=2026-02-30`, { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  assert.equal((await handler(request(`${path}?start=2001-01-02&end=2001-01-03`, { headers }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_owner_overview$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_start: '2001-01-02', p_end: '2001-01-03',
  });
  payload = { error: 'invalid_range' };
  assert.equal((await handler(request(path, { headers }))).status, 422);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('owner reviewer metrics pass the bounded cursor and UTC window', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json({ items: [], next_cursor: null });
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = '/v1/editorial/owner/reviewers';
  assert.equal((await handler(request(`${path}?limit=51`, { headers }))).status, 422);
  assert.equal((await handler(request(`${path}?cursor=invalid`, { headers }))).status, 422);
  assert.equal((await handler(request(`${path}?start=2026-02-30`, { headers }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  assert.equal((await handler(request(`${path}?limit=1&cursor=${userId}&start=2001-01-02`,
    { headers }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_owner_reviewers$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_start: '2001-01-02', p_end: null, p_cursor: userId, p_limit: 1,
  });
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('owner event feed validates filters and forwards exact timestamp cursors', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json({ items: [], next_cursor: null });
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = '/v1/editorial/owner/events';
  for (const query of ['limit=51', 'source=invalid', 'cursor=garbage',
    'cursor=2026-02-30T12:00:00Z~operation:1', 'correlation=bad']) {
    assert.equal((await handler(request(`${path}?${query}`, { headers }))).status, 422);
  }
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const correlation = '9c9a46a2d9ad469f84dfdfb7d6b54ae2';
  const cursor = '2026-10-16T12:00:00.123450+00:00~operation:1';
  const query = new URLSearchParams({ source: 'api', severity: 'error', search: 'fail',
    correlation, cursor, limit: '1' });
  assert.equal((await handler(request(`${path}?${query}`, { headers }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_owner_events$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_start: null, p_end: null, p_source: 'api', p_severity: 'error',
    p_search: 'fail', p_correlation: correlation,
    p_before_time: '2026-10-16T12:00:00.123450+00:00',
    p_before_key: 'operation:1', p_limit: 1,
  });
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('reviewer access requires a versioned capability update and current owner', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const reviewerId = 'fb7214e4-2505-41d3-a47b-98c0d05dcf07';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { user_id: reviewerId, status: 'revoked', version: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const path = `/v1/editorial/reviewers/${reviewerId}/access`;
  assert.equal((await handler(request(path, { method: 'PATCH',
    body: JSON.stringify({ expected_version: 1, status: 'revoked', capabilities: ['review'] }),
  }))).status, 401);
  for (const body of [
    { expected_version: 0, status: 'revoked', capabilities: ['review'] },
    { expected_version: 1, status: 'revoked', capabilities: ['admin'] },
    { expected_version: 1, status: 'active', capabilities: ['review'], user_id: reviewerId },
  ]) {
    assert.equal((await handler(request(path, {
      method: 'PATCH', headers, body: JSON.stringify(body),
    }))).status, 422);
  }
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, status: 'revoked',
      capabilities: ['review', 'review'] }),
  }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_reviewer_access$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_subject_id: reviewerId, p_expected_version: 1,
    p_status: 'revoked', p_capabilities: ['review'],
  });
  payload = { error: 'last_admin' };
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, status: 'revoked',
      capabilities: [] }),
  }))).status, 409);
  payload = { error: 'team_full' };
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 2, status: 'active',
      capabilities: ['review'] }),
  }))).status, 409);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('permanent reviewer removal validates identity and version before the service RPC', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const reviewerId = 'fb7214e4-2505-41d3-a47b-98c0d05dcf07';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal1' });
  const calls = [];
  let payload = { removed_user_id: reviewerId, unassigned_count: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const headers = { authorization: `Bearer ${token}` };
  const path = `/v1/editorial/reviewers/${reviewerId}`;
  assert.equal((await handler(request(`${path}?expected_version=1`, {
    method: 'DELETE',
  }))).status, 401);
  for (const suffix of ['?expected_version=0', '?expected_version=1.2', '']) {
    assert.equal((await handler(request(path + suffix, {
      method: 'DELETE', headers,
    }))).status, 422);
  }
  assert.equal((await handler(request(`${path}?expected_version=1`, {
    method: 'DELETE', headers,
  }))).status, 200);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_reviewer_remove$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_subject_id: reviewerId, p_expected_version: 1,
  });
  payload = { error: 'last_admin' };
  assert.equal((await handler(request(`${path}?expected_version=1`, {
    method: 'DELETE', headers,
  }))).status, 409);
  assert.equal((await handler(request(path, { method: 'PATCH', headers }))).status, 405);
});

test('reviewer invitation verifies Auth identity before adding membership', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const reviewerId = 'fb7214e4-2505-41d3-a47b-98c0d05dcf07';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true,
    editorialInviteRedirectUrl: 'https://review.example.com/invited' }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/rpc/edge_api_editorial_invite_prepare')) {
      return Response.json({ user_id: null, needs_invite: true });
    }
    if (url.includes('/auth/v1/invite?')) {
      return Response.json({ id: reviewerId, email: 'friend@example.com' });
    }
    return Response.json({ user_id: reviewerId, status: 'active', version: 1 });
  });
  const path = '/v1/editorial/reviewers';
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ email: 'invalid', capabilities: ['review'] }),
  }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const result = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ email: ' Friend@Example.com ',
      capabilities: ['review', 'approve', 'review'] }),
  }));
  assert.equal(result.status, 201);
  const provider = calls.find(call => call.url.includes('/auth/v1/invite?'));
  assert.equal(new URL(provider.url).searchParams.get('redirect_to'),
    'https://review.example.com/invited');
  assert.deepEqual(JSON.parse(provider.init.body), { email: 'friend@example.com' });
  assert.equal(provider.init.headers.apikey, config.serviceRoleKey);
  const finish = calls.at(-1);
  assert.match(finish.url, /\/rpc\/edge_api_editorial_invite_finish$/);
  assert.deepEqual(JSON.parse(finish.init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_email: 'friend@example.com', p_invited_id: reviewerId,
    p_capabilities: ['approve', 'review'],
  });
});

test('reviewer invitation blocks an unapproved callback before contacting Auth', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true,
    editorialInviteRedirectUrl: 'https://evil.example/invited' }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json({ user_id: null, needs_invite: true });
  });
  const result = await handler(request('/v1/editorial/reviewers', {
    method: 'POST', headers: { authorization: `Bearer ${token}`,
      'content-type': 'application/json' },
    body: JSON.stringify({ email: 'friend@example.com' }),
  }));
  assert.equal(result.status, 503);
  assert.equal(calls.filter(call => call.url.includes('/auth/v1/invite')).length, 0);
});

test('reviewer invitation rejects a full team before sending email', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json({ error: 'team_full' });
  });
  const result = await handler(request('/v1/editorial/reviewers', {
    method: 'POST', headers: { authorization: `Bearer ${token}`,
      'content-type': 'application/json' },
    body: JSON.stringify({ email: 'friend@example.com' }),
  }));
  assert.equal(result.status, 409);
  assert.equal((await result.json()).detail, 'The team already has 10 active reviewers');
  assert.equal(calls.filter(call => call.url.includes('/auth/v1/invite')).length, 0);
});

test('existing Auth accounts can be enrolled without sending another invitation', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const reviewerId = 'fb7214e4-2505-41d3-a47b-98c0d05dcf07';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/rpc/edge_api_editorial_invite_prepare')) {
      return Response.json({ user_id: reviewerId, needs_invite: false });
    }
    return Response.json({ user_id: reviewerId, status: 'active', version: 1 });
  });
  const result = await handler(request('/v1/editorial/reviewers', {
    method: 'POST', headers: { authorization: `Bearer ${token}`,
      'content-type': 'application/json' },
    body: JSON.stringify({ email: 'friend@example.com' }),
  }));
  assert.equal(result.status, 201);
  assert.equal(calls.filter(call => call.url.includes('/auth/v1/invite')).length, 0);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_invite_finish$/);
});

test('unconfirmed Auth accounts receive a new invitation before enrollment', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const reviewerId = 'fb7214e4-2505-41d3-a47b-98c0d05dcf07';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  const handler = createHandler({ ...config, editorialEnabled: true,
    editorialInviteRedirectUrl: 'https://review.example.com/invited' }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/rpc/edge_api_editorial_invite_prepare')) {
      return Response.json({ user_id: reviewerId, needs_invite: true });
    }
    if (url.includes('/auth/v1/invite?')) {
      return Response.json({ id: reviewerId, email: 'friend@example.com' });
    }
    return Response.json({ user_id: reviewerId, status: 'active', version: 1 });
  });
  const result = await handler(request('/v1/editorial/reviewers', {
    method: 'POST', headers: { authorization: `Bearer ${token}`,
      'content-type': 'application/json' },
    body: JSON.stringify({ email: 'friend@example.com' }),
  }));
  assert.equal(result.status, 201);
  assert.equal(calls.filter(call => call.url.includes('/auth/v1/invite?')).length, 1);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_invite_finish$/);
  assert.equal(JSON.parse(calls.at(-1).init.body).p_invited_id, reviewerId);
});

test('editorial profile requests normalize the name and require the current version', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal1' });
  const calls = [];
  let payload = { user_id: userId, requested_name: 'Reviewer Name', version: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = '/v1/editorial/me/profile';
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  assert.equal((await handler(request(path, { method: 'PATCH',
    body: JSON.stringify({ expected_version: 1, registered_name: 'Reviewer Name' }),
  }))).status, 401);
  for (const body of [
    { expected_version: 0, registered_name: 'Reviewer Name' },
    { expected_version: 2147483648, registered_name: 'Reviewer Name' },
    { expected_version: 1, registered_name: 'R\u200beviewer' },
    { expected_version: 1, registered_name: 'Reviewer Name', user_id: userId },
  ]) {
    assert.equal((await handler(request(path, {
      method: 'PATCH', headers, body: JSON.stringify(body),
    }))).status, 422);
  }
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const updated = await handler(request(path, {
    method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, registered_name: '  Reviewer   Name  ' }),
  }));
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), payload);
  assert.equal(updated.headers.get('cache-control'), 'no-store');
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_request_profile$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_expected_version: 1, p_registered_name: 'Reviewer Name',
  });
  payload = { error: 'version_conflict' };
  const stale = await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, registered_name: 'Reviewer Name' }),
  }));
  assert.equal(stale.status, 409);
  assert.equal((await handler(request(path, { headers }))).status, 405);
});

test('editorial notification timezone changes validate IANA names and current version', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal1' });
  const calls = [];
  let payload = { user_id: userId, notification_timezone: 'Asia/Karachi', version: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = '/v1/editorial/me/notification-timezone';
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  for (const body of [
    { expected_version: 1, timezone: 'Invalid/Nowhere' },
    { expected_version: 0, timezone: 'Asia/Karachi' },
    { expected_version: 2147483648, timezone: 'Asia/Karachi' },
    { expected_version: 1, timezone: 'UTC', user_id: userId },
  ]) {
    assert.equal((await handler(request(path, {
      method: 'PATCH', headers, body: JSON.stringify(body),
    }))).status, 422);
  }
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const updated = await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, timezone: 'Asia/Karachi' }),
  }));
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_notification_timezone$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_expected_version: 1, p_timezone: 'Asia/Karachi',
  });
  payload = { error: 'version_conflict' };
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, timezone: 'UTC' }),
  }))).status, 409);
  assert.equal((await handler(request(path, { headers }))).status, 405);
});

test('editorial authenticator choice forwards only a verified TOTP timestamp', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const verifiedAt = Math.floor(Date.now() / 1000) - 12;
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2', amr: [
    { method: 'password', timestamp: verifiedAt + 10 },
    { method: 'totp', timestamp: verifiedAt },
    { method: 'totp', timestamp: true },
  ] });
  const calls = [];
  let payload = { user_id: userId, require_mfa: false, version: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = '/v1/editorial/me/authenticator';
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  for (const body of [
    { expected_version: 0, require_mfa: false },
    { expected_version: 1, require_mfa: 'false' },
    { expected_version: 1, require_mfa: false, user_id: userId },
  ]) {
    assert.equal((await handler(request(path, { method: 'PATCH', headers,
      body: JSON.stringify(body),
    }))).status, 422);
  }
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const changed = await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, require_mfa: false }),
  }));
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_authenticator$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_expected_version: 1, p_require_mfa: false, p_mfa_verified_at: verifiedAt,
  });
  payload = { error: 'recent_mfa_required' };
  assert.equal((await handler(request(path, { method: 'PATCH', headers,
    body: JSON.stringify({ expected_version: 1, require_mfa: false }),
  }))).status, 403);
  assert.equal((await handler(request(path, { headers }))).status, 405);
});

test('editorial profile approval requires a valid reviewer and current owner session', async () => {
  const sessionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const peerId = '00000000-0000-4000-8000-000000000002';
  const token = editorialToken({ sub: userId, session_id: sessionId, aal: 'aal2' });
  const calls = [];
  let payload = { user_id: peerId, approved_name: 'Reviewer Name', version: 2 };
  const handler = createHandler({ ...config, editorialEnabled: true }, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = `/v1/editorial/reviewers/${peerId}/approve-profile`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  assert.equal((await handler(request(path, { method: 'POST',
    body: JSON.stringify({ expected_version: 1 }),
  }))).status, 401);
  assert.equal((await handler(request('/v1/editorial/reviewers/bad/approve-profile', {
    method: 'POST', headers, body: JSON.stringify({ expected_version: 1 }),
  }))).status, 422);
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ expected_version: 1, approved_name: 'Forged' }),
  }))).status, 422);
  assert.equal(calls.filter(call => call.url.includes('/rpc/')).length, 0);
  const approved = await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ expected_version: 1 }),
  }));
  assert.equal(approved.status, 200);
  assert.deepEqual(await approved.json(), payload);
  assert.match(calls.at(-1).url, /\/rpc\/edge_api_editorial_approve_profile$/);
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal2',
    p_subject_id: peerId, p_expected_version: 1,
  });
  payload = { error: 'self_approval' };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ expected_version: 1 }),
  }))).status, 403);
  payload = { error: 'request_required' };
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ expected_version: 1 }),
  }))).status, 409);
  assert.equal((await handler(request(path, { headers }))).status, 405);
});

test('weekly quiz selection uses the verified account and never exposes a private RPC result to anonymous callers', async () => {
  const calls = [];
  const quiz = { available: false, week_start: '2026-10-12', required_concepts: 7,
    available_concepts: 2, detail: 'Complete more concepts with reviewed questions to unlock this weekly quiz.' };
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(quiz);
  });
  assert.equal((await handler(request('/v1/quizzes/weekly'))).status, 401);
  assert.equal(calls.length, 0);
  const headers = { authorization: 'Bearer account-token' };
  const result = await handler(request('/v1/quizzes/weekly', { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), quiz);
  assert.match(calls[1].url, /\/rpc\/edge_api_weekly_quiz$/);
  assert.deepEqual(JSON.parse(calls[1].init.body), { p_user_id: userId });
  assert.equal((await handler(request('/v1/quizzes/weekly', { method: 'POST', headers }))).status, 405);
  assert.equal(calls.length, 2);
});

test('weekly attempts validate the complete answer set before account-scoped scoring', async () => {
  const quizId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const answers = Array.from({ length: 7 }, (_, i) => ({ question_id: `question-${i}`, selected_index: i % 4 }));
  const calls = [];
  let resultBody = { attempt_id: quizId, quiz_id: quizId, correct_count: 5, results: [] };
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(resultBody);
  });
  const path = `/v1/quizzes/weekly/${quizId}/attempts`;
  const headers = { authorization: 'Bearer account-token', 'content-type': 'application/json' };
  assert.equal((await handler(request(path, { method: 'POST', headers, body: JSON.stringify({ answers: [] }) }))).status, 422);
  assert.equal(calls.length, 1);
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ answers: [...answers.slice(0, 6), answers[0]] }) }))).status, 422);
  assert.equal(calls.length, 2);
  const scored = await handler(request(path, { method: 'POST', headers, body: JSON.stringify({ answers }) }));
  assert.equal(scored.status, 200);
  assert.deepEqual(await scored.json(), resultBody);
  assert.match(calls[3].url, /\/rpc\/edge_api_submit_weekly_quiz$/);
  assert.deepEqual(JSON.parse(calls[3].init.body), { p_user_id: userId, p_quiz_id: quizId, p_answers: answers });
  resultBody = { error: 'invalid' };
  const changed = await handler(request(path, { method: 'POST', headers, body: JSON.stringify({ answers }) }));
  assert.equal(changed.status, 400);
  assert.deepEqual(await changed.json(), { detail: 'Answers must match this quiz exactly' });
  assert.equal((await handler(request(path, { headers }))).status, 405);
});

test('subtopic quiz selection uses only the owned completion and hides missing events', async () => {
  const completionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const calls = [];
  let resultBody = { available: false, completion_id: completionId, reviewed_concepts: 1,
    required_concepts: 3, topic_name: 'Mathematics', subtopic_name: 'Probability',
    detail: 'This optional quiz will unlock when enough reviewed questions are available.' };
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(resultBody);
  });
  const path = `/v1/quizzes/subtopics/${completionId}`;
  assert.equal((await handler(request(path))).status, 401);
  assert.equal(calls.length, 0);
  const headers = { authorization: 'Bearer account-token' };
  const result = await handler(request(path, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), resultBody);
  assert.match(calls[1].url, /\/rpc\/edge_api_subtopic_quiz$/);
  assert.deepEqual(JSON.parse(calls[1].init.body), { p_user_id: userId, p_completion_id: completionId });
  resultBody = { error: 'unavailable' };
  const missing = await handler(request(path, { headers }));
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { detail: 'Completed subtopic not found' });
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
});

test('subtopic attempts validate variable quiz size and score only the verified account', async () => {
  const quizId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const calls = [];
  let payload = { attempt_id: quizId, quiz_id: quizId, correct_count: 2, question_count: 3, results: [] };
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = `/v1/quizzes/subtopics/${quizId}/attempts`;
  const headers = { authorization: 'Bearer account-token', 'content-type': 'application/json' };
  const answers = Array.from({ length: 3 }, (_, i) => ({ question_id: `question-${i}`, selected_index: i }));
  assert.equal((await handler(request(path, { method: 'PUT', headers }))).status, 405);
  assert.equal((await handler(request(path, { method: 'POST', headers,
    body: JSON.stringify({ answers: [...answers.slice(0, 2), answers[0]] }) }))).status, 422);
  assert.equal(calls.length, 1);
  const result = await handler(request(path, { method: 'POST', headers, body: JSON.stringify({ answers }) }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls[2].url, /\/rpc\/edge_api_submit_subtopic_quiz$/);
  assert.deepEqual(JSON.parse(calls[2].init.body), { p_user_id: userId, p_quiz_id: quizId, p_answers: answers });
  payload = { error: 'unavailable' };
  const missing = await handler(request(path, { method: 'POST', headers, body: JSON.stringify({ answers }) }));
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), { detail: 'Subtopic quiz not found' });
});

test('subtopic attempt history is bounded by an owned completion and hides unknown events', async () => {
  const completionId = 'a5a94932-62e0-4780-91c7-af48b93e27ab';
  const calls = [];
  let payload = { items: [{ attempt_id: completionId, correct_count: 2, question_count: 3 }] };
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    return Response.json(payload);
  });
  const path = `/v1/quizzes/subtopics/${completionId}/attempts`;
  assert.equal((await handler(request(path))).status, 401);
  assert.equal(calls.length, 0);
  const headers = { authorization: 'Bearer account-token' };
  const result = await handler(request(path, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls[1].url, /\/rpc\/edge_api_subtopic_quiz_attempts$/);
  assert.deepEqual(JSON.parse(calls[1].init.body), { p_user_id: userId, p_completion_id: completionId });
  payload = { error: 'unavailable' };
  const missing = await handler(request(path, { headers }));
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { detail: 'Completed subtopic not found' });
});

test('daily returns the verified account assignment or typed unavailable state', async () => {
  const calls = [];
  let payload = {
    assigned_for: '2026-10-15', assigned_at: '2026-10-15T08:00:00+00:00',
    completed_at: null, learned: false, outside_followed_topics: false,
    concept: { id: userId, slug: 'hash-tables' },
  };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  const selected = await handler(request('/v1/daily', { headers }));
  assert.equal(selected.status, 200);
  assert.deepEqual(await selected.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_daily$/);
  assert.deepEqual(calls[0].args, {
    p_user_id: userId, p_low: 10, p_reserve: 60, p_active_days: 90, p_today: null,
  });
  payload = { assigned_for: '2026-10-16', reason: 'catalog_exhausted',
    detail: 'You have already been assigned every available concept.' };
  const unavailable = await handler(request('/v1/daily', { headers }));
  assert.equal(unavailable.status, 409);
  assert.deepEqual(await unavailable.json(), payload);
  assert.equal((await handler(request('/v1/daily', { method: 'POST', headers }))).status, 405);
});

test('daily completion is account-scoped and preserves the missing-assignment response', async () => {
  const calls = [];
  let body = { completed: true, assigned_for: '2026-10-15', stats: {
    current: 1, longest: 1, total_learned: 1, total_reviews: 0,
  }, subtopic_completion: null };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(body);
  });
  const headers = { authorization: 'Bearer account-token' };
  const completed = await handler(request('/v1/daily/complete', { method: 'POST', headers }));
  assert.equal(completed.status, 200);
  assert.deepEqual(await completed.json(), body);
  assert.match(calls[0].url, /\/rpc\/edge_api_complete_daily$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_today: null });
  body = null;
  const missing = await handler(request('/v1/daily/complete', { method: 'POST', headers }));
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), {
    detail: 'No concept has been assigned recently. Fetch /v1/daily first.',
  });
  assert.equal((await handler(request('/v1/daily/complete', { headers }))).status, 405);
});

test('startup state uses verified identity, bounded supply settings, and private avatar signing', async () => {
  const ref = `avatars/${userId}/${'a'.repeat(32)}.jpg`;
  const calls = [];
  const state = { today: '2026-10-15', daily: null, daily_availability: 'review_available',
    avatar_ref: ref, avatar_url: null, learned: [], bookmarks: [] };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, init });
    if (url.includes('/storage/v1/object/sign/')) {
      return Response.json({ signedURL: `/object/sign/profile-avatars/${ref}?token=private-signature` });
    }
    return Response.json({ ...state });
  });
  const headers = { authorization: 'Bearer account-token' };
  const result = await handler(request('/v1/me/state?compact=true&reviews=true', { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ...state,
    avatar_url: `${config.supabaseUrl}/storage/v1/object/sign/profile-avatars/${ref}?token=private-signature`,
  });
  assert.match(calls[0].url, /\/rpc\/edge_api_state$/);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    p_user_id: userId, p_compact: true, p_reviews: true,
    p_low: 10, p_reserve: 60, p_active_days: 90, p_today: null,
  });
  assert.equal(calls[1].init.headers.apikey, config.serviceRoleKey);
  assert.deepEqual(JSON.parse(calls[1].init.body), { expiresIn: 120 });
  const invalid = await handler(request('/v1/me/state?compact=maybe', { headers }));
  assert.equal(invalid.status, 422);
  assert.equal(calls.length, 2);
});

test('startup state never signs another account avatar key', async () => {
  let storageCalls = 0;
  const handler = createHandler(config, async (url) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.includes('/storage/v1/')) { storageCalls++; throw Error('must not sign'); }
    return Response.json({ avatar_ref: `avatars/${'b'.repeat(36)}/${'a'.repeat(32)}.jpg` });
  });
  const result = await handler(request('/v1/me/state', { headers: { authorization: 'Bearer account-token' } }));
  assert.equal(result.status, 200);
  assert.equal((await result.json()).avatar_url, null);
  assert.equal(storageCalls, 0);
});

test('topic follow replacement uses the verified account and keeps the state response', async () => {
  const calls = [];
  let payload = { followed_topics: ['software-engineering'], daily: null,
    daily_availability: 'available', avatar_ref: null, avatar_url: null };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  const updated = await handler(request('/v1/me/topics?compact=true', {
    method: 'PUT', headers, body: JSON.stringify({ topics: ['software-engineering'] }),
  }));
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_set_topics$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId,
    p_slugs: ['software-engineering'], p_compact: true, p_today: null });
  payload = { error: 'unknown_topics', topics: ['missing'] };
  const unknown = await handler(request('/v1/me/topics', {
    method: 'PUT', headers, body: JSON.stringify({ topics: ['missing'] }),
  }));
  assert.equal(unknown.status, 400);
  assert.deepEqual(await unknown.json(), { detail: "Unknown topics: ['missing']" });
  const invalid = await handler(request('/v1/me/topics', {
    method: 'PUT', headers, body: JSON.stringify({ topics: [null] }),
  }));
  assert.equal(invalid.status, 422);
  assert.equal(calls.length, 2);
  assert.equal((await handler(request('/v1/me/topics', { headers }))).status, 405);
});

test('profile edit validates the input, preserves timezone errors, and deletes only its old avatar', async () => {
  const oldRef = `avatars/${userId}/${'a'.repeat(32)}.jpg`;
  const calls = [];
  let payload = { state: { display_name: 'Muawiya', bio: null,
    avatar_ref: 'preset:aurora', avatar_url: null, daily: null }, old_avatar_ref: oldRef };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, init });
    return url.includes('/storage/v1/') ? Response.json({}) : Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  const updated = await handler(request('/v1/me?compact=true', {
    method: 'PATCH', headers, body: JSON.stringify({
      display_name: '  Muawiya  ', bio: '  ', avatar_preset: 'aurora',
      timezone: 'Asia/Karachi', initialize_timezone: true,
    }),
  }));
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), payload.state);
  assert.match(calls[0].url, /\/rpc\/edge_api_patch_profile$/);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    p_user_id: userId, p_display_name: 'Muawiya', p_has_bio: true, p_bio: null,
    p_avatar_preset: 'aurora', p_timezone: 'Asia/Karachi',
    p_initialize_timezone: true, p_compact: true, p_today: null,
  });
  assert.match(calls[1].url, /\/storage\/v1\/object\/profile-avatars$/);
  assert.equal(calls[1].init.headers.apikey, config.serviceRoleKey);
  assert.deepEqual(JSON.parse(calls[1].init.body), { prefixes: [oldRef] });

  payload = { error: 'unknown_timezone' };
  const timezone = await handler(request('/v1/me', {
    method: 'PATCH', headers, body: JSON.stringify({ timezone: 'Not/A/Zone' }),
  }));
  assert.equal(timezone.status, 400);
  assert.deepEqual(await timezone.json(), { detail: 'Unknown timezone' });
  assert.equal(calls.length, 3);
  const invalid = await handler(request('/v1/me', {
    method: 'PATCH', headers, body: JSON.stringify({ display_name: '  ' }),
  }));
  assert.equal(invalid.status, 422);
  assert.equal(calls.length, 3);
  assert.equal((await handler(request('/v1/me', { headers }))).status, 405);
});

test('analytics uses only the verified account and preserves the bounded read model', async () => {
  const calls = [];
  const payload = { total_concepts: 0, total_reviews: 0, weekly_quiz_attempts: 0,
    active_days: 0, recent_concepts: [], recent_quizzes: [],
    activity: Array.from({ length: 28 }, (_, index) => ({ day: `2026-10-${String(index + 1).padStart(2, '0')}` })),
    topics: [], subtopics: [], achievements: [] };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  const result = await handler(request('/v1/me/analytics', { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_analytics$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId });
  assert.equal((await handler(request('/v1/me/analytics', { method: 'POST', headers }))).status, 405);
  assert.equal(calls.length, 1);
});

test('sharing settings are private, versioned, and reject unearned selections', async () => {
  const calls = [];
  let payload = { enabled: false, show_name: false, show_avatar: false,
    show_bio: false, show_streak: false, show_learning: false,
    achievement_codes: [], version: 0, public_path: null };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  const missing = await handler(request('/v1/me/profile-sharing'));
  assert.equal(missing.status, 401);
  assert.equal(calls.length, 0);
  const current = await handler(request('/v1/me/profile-sharing', { headers }));
  assert.equal(current.status, 200);
  assert.deepEqual(await current.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_sharing_get$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId });
  assert.equal(current.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.equal(current.headers.get('referrer-policy'), 'no-referrer');

  payload = { ...payload, enabled: true, show_bio: true, version: 1, public_path: `/p/${'a'.repeat(43)}` };
  const changed = await handler(request('/v1/me/profile-sharing', {
    method: 'PUT', headers, body: JSON.stringify({ enabled: true, show_bio: true,
      achievement_codes: [], version: 0 }),
  }));
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), payload);
  assert.match(calls[1].url, /\/rpc\/edge_api_sharing_put$/);
  assert.deepEqual(calls[1].args, {
    p_user_id: userId, p_enabled: true, p_show_name: false,
    p_show_avatar: false, p_show_bio: true, p_show_streak: false,
    p_show_learning: false, p_codes: [], p_version: 0,
  });

  payload = { error: 'version_conflict' };
  const stale = await handler(request('/v1/me/profile-sharing', {
    method: 'PUT', headers, body: JSON.stringify({ version: 0 }),
  }));
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { detail: 'Settings changed. Reload before saving.' });
  payload = { error: 'unearned_achievements' };
  const unearned = await handler(request('/v1/me/profile-sharing', {
    method: 'PUT', headers, body: JSON.stringify({ version: 1, achievement_codes: ['concept_1'] }),
  }));
  assert.equal(unearned.status, 422);
  assert.deepEqual(await unearned.json(), { detail: 'Only earned achievements can be shared' });
  for (const body of [{ version: -1 }, { version: 1, enabled: 'yes' },
    { version: 1, achievement_codes: [null] }, { version: 1, other_account: userId }]) {
    const invalid = await handler(request('/v1/me/profile-sharing', {
      method: 'PUT', headers, body: JSON.stringify(body),
    }));
    assert.equal(invalid.status, 422);
  }
  assert.equal(calls.length, 4);
  assert.equal((await handler(request('/v1/me/profile-sharing', { method: 'POST', headers }))).status, 405);
});

test('public profile is anonymous, field-filtered, and never exposes the private avatar key', async () => {
  const token = 'a'.repeat(43);
  const key = `avatars/${userId}/${'b'.repeat(32)}.jpg`;
  const calls = [];
  let payload = { profile: { achievements: [{ name: 'First concept', description: 'Learned one',
    internal_code: 'concept_1' }], bio: 'Selected bio', hidden_email: 'private@example.invalid' },
    avatar_key: key, avatar_owner: userId };
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/storage/v1/object/sign/')) {
      return Response.json({ signedURL: `/object/sign/profile-avatars/${key}?token=temporary` });
    }
    if (url.endsWith('/auth/v1/user')) throw Error('anonymous route must not authenticate');
    return Response.json(payload);
  });
  const shown = await handler(request(`/v1/public-profiles/${token}`));
  assert.equal(shown.status, 200);
  assert.deepEqual(await shown.json(), { achievements: [{ name: 'First concept', description: 'Learned one' }],
    bio: 'Selected bio', avatar_url: `${config.supabaseUrl}/storage/v1/object/sign/profile-avatars/${key}?token=temporary` });
  assert.match(calls[0].url, /\/rpc\/edge_api_public_profile$/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { p_token: token });
  assert.equal(shown.headers.get('cache-control'), 'no-store');
  assert.equal(shown.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.equal(shown.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(shown.headers.get('x-content-type-options'), 'nosniff');

  payload = null;
  const revoked = await handler(request(`/v1/public-profiles/${token}`));
  assert.equal(revoked.status, 404);
  assert.deepEqual(await revoked.json(), { detail: 'Profile unavailable' });
  const invalid = await handler(request('/v1/public-profiles/bad-token'));
  assert.equal(invalid.status, 404);
  assert.equal(calls.length, 3);
  assert.equal((await handler(request(`/v1/public-profiles/${token}`, { method: 'POST' }))).status, 405);
});

test('public profile signs only an owner-matching private avatar key', async () => {
  const token = 'c'.repeat(43);
  let storageCalls = 0;
  const handler = createHandler(config, async url => {
    if (url.includes('/storage/v1/')) { storageCalls++; throw Error('must not sign'); }
    return Response.json({ profile: { achievements: [] },
      avatar_key: `avatars/${'d'.repeat(36)}/${'e'.repeat(32)}.jpg`, avatar_owner: userId });
  });
  const result = await handler(request(`/v1/public-profiles/${token}`));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { achievements: [] });
  assert.equal(storageCalls, 0);
});

test('connection settings use verified identity and reject stale or malformed writes', async () => {
  const calls = [];
  let payload = { accepting_requests: false, version: 0 };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request('/v1/me/connections/settings'))).status, 401);
  const current = await handler(request('/v1/me/connections/settings', { headers }));
  assert.equal(current.status, 200);
  assert.deepEqual(await current.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_connection_settings_get$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId });
  payload = { accepting_requests: true, version: 1 };
  const updated = await handler(request('/v1/me/connections/settings', {
    method: 'PUT', headers, body: JSON.stringify({ accepting_requests: true, version: 0 }),
  }));
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), payload);
  assert.match(calls[1].url, /\/rpc\/edge_api_connection_settings_put$/);
  assert.deepEqual(calls[1].args, { p_user_id: userId, p_accepting: true, p_version: 0 });
  payload = { error: 'version_conflict' };
  const stale = await handler(request('/v1/me/connections/settings', {
    method: 'PUT', headers, body: JSON.stringify({ accepting_requests: false, version: 0 }),
  }));
  assert.equal(stale.status, 409);
  assert.equal(stale.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.deepEqual(await stale.json(), { detail: 'Settings changed. Reload before saving.' });
  for (const body of [{ accepting_requests: 'yes', version: 0 },
    { accepting_requests: true, version: -1 },
    { accepting_requests: true, version: 0, other_user: userId }]) {
    assert.equal((await handler(request('/v1/me/connections/settings', {
      method: 'PUT', headers, body: JSON.stringify(body),
    }))).status, 422);
  }
  assert.equal(calls.length, 3);
  assert.equal((await handler(request('/v1/me/connections/settings', {
    method: 'POST', headers,
  }))).status, 405);
});

test('connection list scopes kind and cursor to the verified account', async () => {
  const cursor = '00000000-0000-4000-8000-000000000001';
  const calls = [];
  const page = { items: [{ id: cursor, display_name: 'Private learner', public_path: null }],
    next_cursor: null };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(page);
  });
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request('/v1/me/connections'))).status, 401);
  const listed = await handler(request(`/v1/me/connections?kind=blocked&cursor=${cursor}&limit=1`, { headers }));
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), page);
  assert.equal(listed.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.match(calls[0].url, /\/rpc\/edge_api_connections$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId,
    p_kind: 'blocked', p_cursor: cursor, p_limit: 1 });
  const defaultPage = await handler(request('/v1/me/connections', { headers }));
  assert.equal(defaultPage.status, 200);
  assert.deepEqual(calls[1].args, { p_user_id: userId,
    p_kind: 'accepted', p_cursor: null, p_limit: 25 });
  for (const query of ['kind=unknown', 'cursor=bad', 'limit=0', 'limit=51']) {
    assert.equal((await handler(request(`/v1/me/connections?${query}`, { headers }))).status, 422);
  }
  assert.equal(calls.length, 2);
  assert.equal((await handler(request('/v1/me/connections', { method: 'POST', headers }))).status, 405);
});

test('connection status uses only the verified account and a valid shared token', async () => {
  const token = 's'.repeat(43);
  const calls = [];
  const status = { id: null, state: 'available', retry_after: null };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(status);
  });
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request(`/v1/me/connections/with/${token}`))).status, 401);
  const result = await handler(request(`/v1/me/connections/with/${token}`, { headers }));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.deepEqual(await result.json(), status);
  assert.match(calls[0].url, /\/rpc\/edge_api_connection_status$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_token: token });
  assert.equal((await handler(request('/v1/me/connections/with/bad', { headers }))).status, 404);
  assert.equal(calls.length, 1);
});

test('connection requests preserve pair status, privacy, and retry headers', async () => {
  const token = 'r'.repeat(43);
  const calls = [];
  let payload = { id: '00000000-0000-4000-8000-000000000001', state: 'outgoing', retry_after: null };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  const path = `/v1/me/connections/with/${token}`;
  assert.equal((await handler(request(path, { method: 'POST' }))).status, 401);
  const sent = await handler(request(path, { method: 'POST', headers }));
  assert.equal(sent.status, 200);
  assert.deepEqual(await sent.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_connection_request$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_token: token });
  for (const [error, status] of [['unavailable', 404], ['self', 400], ['incoming', 409]]) {
    payload = { error };
    const denied = await handler(request(path, { method: 'POST', headers }));
    assert.equal(denied.status, status);
    assert.equal(denied.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    assert.ok((await denied.json()).detail);
  }
  payload = { error: 'cooldown', retry_after: 604800 };
  const cooldown = await handler(request(path, { method: 'POST', headers }));
  assert.equal(cooldown.status, 429);
  assert.equal(cooldown.headers.get('retry-after'), '604800');
  payload = { error: 'limit', retry_after: 86400 };
  const limited = await handler(request(path, { method: 'POST', headers }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '86400');
  assert.equal((await handler(request('/v1/me/connections/with/bad', {
    method: 'POST', headers,
  }))).status, 404);
  assert.equal((await handler(request(path, { method: 'DELETE', headers }))).status, 405);
  assert.equal(calls.length, 6);
});

test('blocking a public connection token is authenticated and returns private 204', async () => {
  const token = 'b'.repeat(43);
  const calls = [];
  let payload = { ok: true };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const path = `/v1/me/connections/with/${token}/block`;
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request(path, { method: 'POST' }))).status, 401);
  const blocked = await handler(request(path, { method: 'POST', headers }));
  assert.equal(blocked.status, 204);
  assert.equal(blocked.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.match(calls[0].url, /\/rpc\/edge_api_connection_block_token$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_token: token });
  payload = { error: 'unavailable' };
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 404);
  payload = { error: 'self' };
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 400);
  assert.equal((await handler(request('/v1/me/connections/with/bad/block', {
    method: 'POST', headers,
  }))).status, 404);
  assert.equal((await handler(request(path, { method: 'GET', headers }))).status, 405);
  assert.equal(calls.length, 3);
});

test('directed relationship blocking reuses the pair-safe RPC and hides self identity', async () => {
  const token = 'c'.repeat(43);
  const calls = [];
  let payload = { ok: true };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const path = `/v1/me/relationships/with/${token}/block`;
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request(path, { method: 'POST' }))).status, 401);
  const blocked = await handler(request(path, { method: 'POST', headers }));
  assert.equal(blocked.status, 204);
  assert.equal(blocked.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.match(calls[0].url, /\/rpc\/edge_api_connection_block_token$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_token: token });
  payload = { error: 'self' };
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 404);
  payload = { error: 'unavailable' };
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 404);
  assert.equal((await handler(request('/v1/me/relationships/with/bad/block', {
    method: 'POST', headers,
  }))).status, 404);
  assert.equal((await handler(request(path, { method: 'GET', headers }))).status, 405);
  assert.equal(calls.length, 3);
});

test('connection actions use the verified account and validate method, ID, and action', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const calls = [];
  let payload = { ok: true };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const path = `/v1/me/connections/${id}/actions`;
  const headers = { authorization: 'Bearer account-token' };
  const body = JSON.stringify({ action: 'accept' });
  assert.equal((await handler(request(path, { method: 'POST', body }))).status, 401);
  const accepted = await handler(request(path, { method: 'POST', headers, body }));
  assert.equal(accepted.status, 204);
  assert.equal(accepted.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.match(calls[0].url, /\/rpc\/edge_api_connection_action$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId,
    p_connection_id: id, p_action: 'accept' });
  for (const [error, status] of [['unavailable', 404], ['recipient_only', 403],
    ['sender_only', 403], ['changed', 409], ['invalid', 422]]) {
    payload = { error };
    assert.equal((await handler(request(path, { method: 'POST', headers, body }))).status, status);
  }
  assert.equal((await handler(request('/v1/me/connections/bad/actions', {
    method: 'POST', headers, body,
  }))).status, 422);
  for (const invalid of [{ action: 'approve' }, { action: 'accept', user_id: userId }]) {
    assert.equal((await handler(request(path, {
      method: 'POST', headers, body: JSON.stringify(invalid),
    }))).status, 422);
  }
  assert.equal((await handler(request(path, { method: 'GET', headers }))).status, 405);
  assert.equal(calls.length, 6);
});

test('unblock deletes only the verified account block and remains idempotent', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json({ ok: true });
  });
  const path = `/v1/me/connections/blocks/${id}`;
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request(path, { method: 'DELETE' }))).status, 401);
  for (let repeat = 0; repeat < 2; repeat++) {
    const result = await handler(request(path, { method: 'DELETE', headers }));
    assert.equal(result.status, 204);
    assert.equal(result.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  }
  assert.match(calls[0].url, /\/rpc\/edge_api_connection_unblock$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_block_id: id });
  assert.equal((await handler(request('/v1/me/connections/blocks/bad', {
    method: 'DELETE', headers,
  }))).status, 422);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
  assert.equal(calls.length, 2);
});

test('directed relationship status uses the verified caller and hides invalid tokens', async () => {
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json({ state: 'available', relationship_id: null });
  });
  const path = `/v1/me/relationships/with/${'a'.repeat(43)}`;
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request(path))).status, 401);
  const result = await handler(request(path, { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { state: 'available', relationship_id: null });
  assert.equal(result.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.match(calls[0].url, /\/rpc\/edge_api_relationship_status$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_token: 'a'.repeat(43) });
  assert.equal((await handler(request('/v1/me/relationships/with/bad', { headers }))).status, 404);
  assert.equal((await handler(request(path, { method: 'DELETE', headers }))).status, 405);
  assert.equal(calls.length, 1);
});

test('directed connect preserves caller scope, privacy, and rate-limit header', async () => {
  const calls = [];
  let reply = { state: 'connected', relationship_id: '00000000-0000-4000-8000-000000000001' };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(reply);
  });
  const path = `/v1/me/relationships/with/${'a'.repeat(43)}`;
  const headers = { authorization: 'Bearer account-token' };
  const created = await handler(request(path, { method: 'POST', headers }));
  assert.equal(created.status, 200);
  assert.deepEqual(await created.json(), reply);
  assert.match(calls[0].url, /\/rpc\/edge_api_relationship_connect$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_token: 'a'.repeat(43) });
  reply = { error: 'unavailable' };
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 404);
  reply = { error: 'limit', retry_after: 86400 };
  const limited = await handler(request(path, { method: 'POST', headers }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '86400');
  assert.equal((await handler(request('/v1/me/relationships/with/bad', {
    method: 'POST', headers,
  }))).status, 404);
  assert.equal(calls.length, 3);
});

test('directed relationship removal is authenticated, owner-bound, and idempotent', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json({ ok: true });
  });
  const path = `/v1/me/relationships/${id}`;
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request(path, { method: 'DELETE' }))).status, 401);
  for (let repeat = 0; repeat < 2; repeat++) {
    const removed = await handler(request(path, { method: 'DELETE', headers }));
    assert.equal(removed.status, 204);
    assert.equal(removed.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  }
  assert.match(calls[0].url, /\/rpc\/edge_api_relationship_remove$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_relationship_id: id });
  assert.equal((await handler(request('/v1/me/relationships/bad', {
    method: 'DELETE', headers,
  }))).status, 422);
  assert.equal((await handler(request(path, { method: 'POST', headers }))).status, 405);
  assert.equal(calls.length, 2);
});

test('blocking an owned relationship ID is private and works after token revocation', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json({ ok: true });
  });
  const path = `/v1/me/relationships/${id}/block`;
  const headers = { authorization: 'Bearer account-token' };
  assert.equal((await handler(request(path, { method: 'POST' }))).status, 401);
  for (let repeat = 0; repeat < 2; repeat++) {
    const blocked = await handler(request(path, { method: 'POST', headers }));
    assert.equal(blocked.status, 204);
    assert.equal(blocked.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  }
  assert.match(calls[0].url, /\/rpc\/edge_api_relationship_block$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_relationship_id: id });
  assert.equal((await handler(request('/v1/me/relationships/bad/block', {
    method: 'POST', headers,
  }))).status, 422);
  assert.equal((await handler(request(path, { method: 'DELETE', headers }))).status, 405);
  assert.equal(calls.length, 2);
});

test('directed pages hide internal avatar data and sign only owner-bound photos', async () => {
  const peer = '00000000-0000-4000-8000-000000000002';
  const firstId = '00000000-0000-4000-8000-000000000003';
  const photo = `avatars/${peer}/${'a'.repeat(32)}.jpg`;
  const cursor = `2026-10-15T12:00:00.000000Z:${firstId}`;
  const rpcCalls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.includes('/storage/v1/object/sign/')) {
      assert.match(url, new RegExp(`${peer}/`));
      return Response.json({ signedURL: `/object/sign/profile-avatars/${photo}?token=short` });
    }
    rpcCalls.push({ url, args: JSON.parse(init.body) });
    return Response.json({ items: [
      { id: firstId, display_name: 'Private learner', public_path: `/p/${'a'.repeat(43)}`,
        avatar_ref: null, avatar_key: photo, avatar_owner: peer, sort_time: 'internal' },
      { id: '00000000-0000-4000-8000-000000000004', display_name: 'Older',
        public_path: null, avatar_ref: 'preset:aurora', avatar_key: null,
        avatar_owner: null, sort_time: 'internal' },
    ], next_cursor: cursor });
  });
  const headers = { authorization: 'Bearer account-token' };
  const path = `/v1/me/relationships?limit=2&cursor=${encodeURIComponent(cursor)}`;
  assert.equal((await handler(request(path))).status, 401);
  const result = await handler(request(path, { headers }));
  assert.equal(result.status, 200);
  const page = await result.json();
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].avatar_ref, null);
  assert.match(page.items[0].avatar_url, new RegExp(`${peer}/`));
  assert.equal(page.items[1].avatar_ref, 'preset:aurora');
  assert.equal(page.items[1].avatar_url, null);
  assert.equal(page.items[0].avatar_key, undefined);
  assert.equal(page.items[0].avatar_owner, undefined);
  assert.equal(page.items[0].sort_time, undefined);
  assert.equal(page.next_cursor, cursor);
  assert.match(rpcCalls[0].url, /\/rpc\/edge_api_relationships$/);
  assert.deepEqual(rpcCalls[0].args, { p_user_id: userId,
    p_cursor_at: '2026-10-15T12:00:00.000000Z', p_cursor_id: firstId, p_limit: 2 });
  assert.equal((await handler(request('/v1/me/relationships?cursor=bad', { headers }))).status, 422);
  const invalidDate = `2026-02-30T12:00:00Z:${firstId}`;
  assert.equal((await handler(request(`/v1/me/relationships?cursor=${encodeURIComponent(invalidDate)}`,
    { headers }))).status, 422);
  assert.equal((await handler(request('/v1/me/relationships?limit=51', { headers }))).status, 422);
  assert.equal((await handler(request('/v1/me/relationships', { method: 'POST', headers }))).status, 405);
  assert.equal(rpcCalls.length, 1);
});

test('directed pages never sign a photo key from another account', async () => {
  const peer = '00000000-0000-4000-8000-000000000002';
  let storageCalls = 0;
  const handler = createHandler(config, async (url) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.includes('/storage/v1/')) storageCalls++;
    return Response.json({ items: [{
      id: '00000000-0000-4000-8000-000000000003', display_name: 'Private learner',
      public_path: null, avatar_ref: null,
      avatar_key: `avatars/${userId}/${'a'.repeat(32)}.jpg`, avatar_owner: peer,
    }], next_cursor: null });
  });
  const result = await handler(request('/v1/me/relationships', {
    headers: { authorization: 'Bearer account-token' },
  }));
  assert.equal(result.status, 200);
  assert.equal((await result.json()).items[0].avatar_url, null);
  assert.equal(storageCalls, 0);
});

test('achievements are account-scoped and acknowledgment validates its code list', async () => {
  const calls = [];
  const payload = { current_streak: 1, longest_streak: 2, items: [{ code: 'first-concept', seen_at: null }] };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(url.endsWith('/rpc/edge_api_achievements') ? payload : null);
  });
  const headers = { authorization: 'Bearer account-token' };
  const result = await handler(request('/v1/me/achievements', { headers }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_achievements$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId });
  const seen = await handler(request('/v1/me/achievements/seen', {
    method: 'POST', headers, body: JSON.stringify({ codes: ['first-concept'] }),
  }));
  assert.equal(seen.status, 204);
  assert.match(calls[1].url, /\/rpc\/edge_api_achievements_seen$/);
  assert.deepEqual(calls[1].args, { p_user_id: userId, p_codes: ['first-concept'] });
  const invalid = await handler(request('/v1/me/achievements/seen', {
    method: 'POST', headers, body: JSON.stringify({ codes: [] }),
  }));
  assert.equal(invalid.status, 422);
  assert.equal(calls.length, 2);
  assert.equal((await handler(request('/v1/me/achievements/seen', { headers }))).status, 405);
});

test('review completion uses the verified account and preserves conflict response', async () => {
  const reviewId = '42fb4109-a67a-4b2d-a824-4d4635001c3e';
  const calls = [];
  let payload = { completed: true, assigned_for: '2026-10-15', stats: {
    current: 1, longest: 1, total_learned: 2, total_reviews: 1,
  }, subtopic_completion: null };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(payload);
  });
  const headers = { authorization: 'Bearer account-token' };
  const completed = await handler(request(`/v1/reviews/${reviewId}/complete`, { method: 'POST', headers }));
  assert.equal(completed.status, 200);
  assert.deepEqual(await completed.json(), payload);
  assert.match(calls[0].url, /\/rpc\/edge_api_complete_review$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_review_id: reviewId, p_today: null });
  payload = null;
  const stale = await handler(request(`/v1/reviews/${reviewId}/complete`, { method: 'POST', headers }));
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { detail: 'Review is unavailable or its completion window has ended' });
  const invalid = await handler(request('/v1/reviews/not-a-uuid/complete', { method: 'POST', headers }));
  assert.equal(invalid.status, 422);
  assert.equal(calls.length, 2);
  assert.equal((await handler(request(`/v1/reviews/${reviewId}/complete`, { headers }))).status, 405);
});

test('rejected or malformed Auth responses cannot reach the service RPC', async () => {
  for (const authResult of [new Response(null, { status: 401 }), Response.json({ id: 'not-a-uuid' })]) {
    let calls = 0;
    const handler = createHandler(config, async () => { calls++; return authResult; });
    const result = await handler(request('/v1/topics', { headers: { authorization: 'Bearer bad-token' } }));
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { detail: 'Invalid or expired token' });
    assert.equal(calls, 1);
  }
});

test('published concept detail uses the verified account and keeps the existing body', async () => {
  const calls = [];
  const body = { id: 'concept-1', slug: 'hash-tables', title: 'Hash Tables', like_count: 0 };
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    return url.endsWith('/auth/v1/user') ? Response.json({ id: userId }) : Response.json(body);
  });
  const result = await handler(request('/v1/concepts/hash-tables', { headers: { authorization: 'Bearer account-token' } }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), body);
  assert.match(calls[1].url, /\/rpc\/edge_api_concept$/);
  assert.deepEqual(JSON.parse(calls[1].init.body), { p_user_id: userId, p_slug: 'hash-tables' });
});

test('like and save writes are idempotent method-to-state operations', async () => {
  const writes = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    writes.push(JSON.parse(init.body));
    return Response.json(true);
  });
  for (const [method, kind, on] of [
    ['PUT', 'like', true], ['DELETE', 'like', false],
    ['PUT', 'save', true], ['DELETE', 'save', false],
  ]) {
    const result = await handler(request(`/v1/concepts/hash-tables/${kind}`, {
      method, headers: { authorization: 'Bearer account-token' },
    }));
    assert.equal(result.status, 204);
    assert.equal(await result.text(), '');
    assert.deepEqual(writes.at(-1), { p_user_id: userId, p_slug: 'hash-tables', p_kind: kind, p_on: on });
  }
});

test('missing concepts return the original not-found contracts', async () => {
  const handler = createHandler(config, async url =>
    url.endsWith('/auth/v1/user') ? Response.json({ id: userId }) : Response.json(null));
  const headers = { authorization: 'Bearer account-token' };
  const detail = await handler(request('/v1/concepts/missing', { headers }));
  assert.equal(detail.status, 404);
  assert.deepEqual(await detail.json(), { detail: 'Concept not found' });
  const writeHandler = createHandler(config, async url =>
    url.endsWith('/auth/v1/user') ? Response.json({ id: userId }) : Response.json(false));
  const write = await writeHandler(request('/v1/concepts/missing/save', { method: 'PUT', headers }));
  assert.equal(write.status, 404);
});

test('notification preferences preserve the older-client weekly choice', async () => {
  const calls = [];
  const prefs = { enabled: false, weekly_quiz_enabled: true, reminder_times: ['08:00', '20:00'] };
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, input: JSON.parse(init.body) });
    return Response.json(prefs);
  });
  const headers = { authorization: 'Bearer account-token', 'content-type': 'application/json' };
  const get = await handler(request('/v1/me/notifications', { headers }));
  assert.deepEqual(await get.json(), prefs);
  assert.match(calls[0].url, /\/rpc\/edge_api_notifications$/);
  const put = await handler(request('/v1/me/notifications', {
    method: 'PUT', headers,
    body: JSON.stringify({ enabled: false, reminder_times: ['20:00', '08:00', '08:00'] }),
  }));
  assert.equal(put.status, 200);
  assert.deepEqual(calls[1].input, {
    p_user_id: userId, p_enabled: false, p_weekly: null, p_times: ['08:00', '20:00'],
  });
});

test('streak statistics use only the verified account', async () => {
  const stats = { current: 3, longest: 7, total_learned: 26, total_reviews: 2 };
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(stats);
  });
  const result = await handler(request('/v1/me/stats', {
    headers: { authorization: 'Bearer account-token' },
  }));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), stats);
  assert.match(calls[0].url, /\/rpc\/edge_api_stats$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId });
});

test('history and saved pages use verified identity and bounded cursors', async () => {
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json({ items: [], next_cursor: null });
  });
  const headers = { authorization: 'Bearer account-token' };
  const history = await handler(request('/v1/me/history?cursor=2026-10-14&limit=2', { headers }));
  assert.equal(history.status, 200);
  assert.match(calls[0].url, /\/rpc\/edge_api_history$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId, p_before: '2026-10-14', p_limit: 2 });

  const cursor = Buffer.from(JSON.stringify(['2026-10-14T08:30:00.000000+00:00', userId])).toString('base64url');
  const saved = await handler(request(`/v1/me/saved?cursor=${cursor}&limit=1`, { headers }));
  assert.equal(saved.status, 200);
  assert.match(calls[1].url, /\/rpc\/edge_api_saved$/);
  assert.deepEqual(calls[1].args, {
    p_user_id: userId, p_before: '2026-10-14T08:30:00.000000+00:00',
    p_concept_id: userId, p_limit: 1,
  });
});

test('invalid pagination is rejected before service-role RPC access', async () => {
  let serviceCalls = 0;
  const handler = createHandler(config, async url => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    serviceCalls++;
    return Response.json({ items: [], next_cursor: null });
  });
  const headers = { authorization: 'Bearer account-token' };
  for (const [path, status] of [
    ['/v1/me/history?cursor=2026-02-30', 422],
    ['/v1/me/history?limit=101', 422],
    ['/v1/me/saved?cursor=not-base64', 400],
    ['/v1/me/saved?limit=0', 422],
  ]) {
    assert.equal((await handler(request(path, { headers }))).status, status);
  }
  assert.equal(serviceCalls, 0);
  assert.equal((await handler(request('/v1/me/history'))).status, 401);
});

test('subtopic progress and seen writes use the verified account', async () => {
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push({ url, args: JSON.parse(init.body) });
    return Response.json(url.endsWith('edge_api_subtopic_progress') ? { items: [] } : true);
  });
  const headers = { authorization: 'Bearer account-token', 'content-type': 'application/json' };
  const progress = await handler(request('/v1/me/subtopics/progress', { headers }));
  assert.equal(progress.status, 200);
  assert.deepEqual(await progress.json(), { items: [] });
  assert.match(calls[0].url, /\/rpc\/edge_api_subtopic_progress$/);
  assert.deepEqual(calls[0].args, { p_user_id: userId });

  const seen = await handler(request('/v1/me/subtopics/completions/seen', {
    method: 'POST', headers, body: JSON.stringify({ ids: [userId] }),
  }));
  assert.equal(seen.status, 204);
  assert.match(calls[1].url, /\/rpc\/edge_api_mark_subtopics_seen$/);
  assert.deepEqual(calls[1].args, { p_user_id: userId, p_ids: [userId] });
});

test('subtopic acknowledgment rejects invalid IDs before service-role access', async () => {
  let serviceCalls = 0;
  const handler = createHandler(config, async url => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    serviceCalls++;
    return Response.json(true);
  });
  const headers = { authorization: 'Bearer account-token', 'content-type': 'application/json' };
  for (const ids of [[], ['invalid-id'], Array(101).fill(userId)]) {
    const result = await handler(request('/v1/me/subtopics/completions/seen', {
      method: 'POST', headers, body: JSON.stringify({ ids }),
    }));
    assert.equal(result.status, 422);
  }
  assert.equal(serviceCalls, 0);
  assert.equal((await handler(request('/v1/me/subtopics/completions/seen', { headers }))).status, 405);
});

test('invalid or excessive preference bodies fail before database access', async () => {
  let calls = 0;
  const handler = createHandler(config, async url => {
    calls++;
    return url.endsWith('/auth/v1/user') ? Response.json({ id: userId }) : Response.json({});
  });
  const headers = { authorization: 'Bearer account-token', 'content-type': 'application/json' };
  const invalid = await handler(request('/v1/me/notifications', {
    method: 'PUT', headers, body: JSON.stringify({ enabled: true, reminder_times: ['25:00'] }),
  }));
  assert.equal(invalid.status, 422);
  const excessive = await handler(request('/v1/me/notifications', {
    method: 'PUT', headers, body: JSON.stringify({ enabled: true, reminder_times: ['08:00'], filler: 'x'.repeat(5000) }),
  }));
  assert.equal(excessive.status, 413);
  assert.equal(calls, 2); // Auth only; no service RPC.
});

test('push-token registration and bodyless sign-out use the verified account', async () => {
  const calls = [];
  const handler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    calls.push(JSON.parse(init.body));
    return Response.json(true);
  });
  const headers = { authorization: 'Bearer account-token', 'content-type': 'application/json' };
  const registered = await handler(request('/v1/me/push-token', {
    method: 'POST', headers,
    body: JSON.stringify({ expo_push_token: 'ExponentPushToken[test-device]', platform: 'android' }),
  }));
  assert.equal(registered.status, 204);
  assert.deepEqual(calls[0], {
    p_user_id: userId, p_token: 'ExponentPushToken[test-device]',
    p_platform: 'android', p_register: true,
  });
  const removed = await handler(request('/v1/me/push-token', { method: 'DELETE', headers }));
  assert.equal(removed.status, 204);
  assert.deepEqual(calls[1], {
    p_user_id: userId, p_token: null, p_platform: null, p_register: false,
  });
});

test('upstream failures are generic and do not reveal secrets', async () => {
  const logs = [];
  const originalLog = console.error;
  console.error = line => logs.push(line);
  try {
    const handler = createHandler(config, async () => new Response('provider-secret', { status: 500 }));
    const result = await handler(request('/health'));
    assert.equal(result.status, 503);
    const body = await result.text();
    assert.equal(body.includes('provider-secret'), false);
    assert.equal(body.includes(config.serviceRoleKey), false);
    assert.equal(result.headers.get('retry-after'), '30');
    assert.match(result.headers.get('x-incident-id'), /^[0-9a-f]{32}$/);
    assert.equal(JSON.parse(body).error.code, 'service_unavailable');
    assert.deepEqual(logs, [`Candidate API incident ${result.headers.get('x-incident-id')}: database:500:edge_api_health:status`]);
    const authHandler = createHandler(config, async () => new Response('private-auth-detail', { status: 502 }));
    const authResult = await authHandler(request('/v1/topics', {
      headers: { authorization: 'Bearer private-user-token' },
    }));
    assert.equal(authResult.status, 503);
    assert.equal(logs[1], `Candidate API incident ${authResult.headers.get('x-incident-id')}: auth:502:unknown:status`);
    const timeoutHandler = createHandler({ ...config,
      rateLimit: { readsPerMinute: 120, writesPerMinute: 60 } }, async url => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      throw Object.assign(new Error('private-upstream-url'), { name: 'TimeoutError' });
    });
    const timeoutResult = await timeoutHandler(request('/v1/topics', {
      headers: { authorization: 'Bearer private-user-token' },
    }));
    assert.equal(timeoutResult.status, 503);
    assert.equal(logs[2], `Candidate API incident ${timeoutResult.headers.get('x-incident-id')}: database:0:edge_api_request_retry_after:timeout`);
    assert.equal(logs.join(' ').includes('private-user-token'), false);
    assert.equal(logs.join(' ').includes('provider-secret'), false);
    assert.equal(logs.join(' ').includes('private-upstream-url'), false);
  } finally {
    console.error = originalLog;
  }
});

test('DELETE /v1/me validates confirmation, blocks editorial accounts, and hard-deletes learner accounts', async () => {
  const avatarFile = `${'a'.repeat(32)}.jpg`;
  const olderFile = `${'b'.repeat(32)}.jpg`;
  const avatarKey = `avatars/${userId}/${avatarFile}`;
  const olderKey = `avatars/${userId}/${olderFile}`;
  const headers = {
    authorization: 'Bearer account-token',
    'content-type': 'application/json',
  };

  // Invalid confirmation payloads fail before any DB, Auth Admin, or Storage call.
  const invalidCalls = [];
  const invalidHandler = createHandler(config, async (url) => {
    invalidCalls.push(url);
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    throw new Error(`Unexpected upstream call: ${url}`);
  });
  for (const body of ['', '{}', '{"confirm":"delete"}', '{"confirm":"DELETE","extra":true}']) {
    const res = await invalidHandler(request('/v1/me', { method: 'DELETE', headers, body }));
    assert.equal(res.status, 422);
  }
  assert.equal(invalidCalls.length, 4);

  // Editorial accounts, active avatar uploads, concurrent deletions, and deleted users
  // are rejected before touching Auth Admin or Storage.
  const editorialCalls = [];
  const editorialHandler = createHandler(config, async (url) => {
    editorialCalls.push(url);
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
      return Response.json({ allowed: false, reason: 'editorial_account' });
    }
    throw new Error(`Unexpected upstream call: ${url}`);
  });
  const blocked = await editorialHandler(request('/v1/me', {
    method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
  }));
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).detail, /contact@codingmoves\.com/);
  assert.equal(editorialCalls.length, 2);

  for (const [beginPayload, expectedStatus, expectedPattern] of [
    [{ allowed: false, reason: 'avatar_write_in_progress' }, 409, /profile photo update/i],
    [{ allowed: false, reason: 'deletion_in_progress' }, 409, /already in progress/i],
    [{ error: 'not_found' }, 401, /Invalid or expired token/],
  ]) {
    const precheckCalls = [];
    const precheckHandler = createHandler(config, async (url) => {
      precheckCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json(beginPayload);
      }
      throw new Error(`Must not proceed after begin rejection: ${url}`);
    });
    const res = await precheckHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(res.status, expectedStatus);
    assert.match((await res.json()).detail, expectedPattern);
    assert.equal(precheckCalls.length, 2);
  }

  // Learner account acquires a delete lease, lists and removes ALL objects under avatars/<userId>,
  // verifies Storage is empty, confirms the delete lease is still intact, and only then
  // hard-deletes via Auth Admin.
  const calls = [];
  let deleteOpId = null;
  let remaining = [
    { name: olderFile, id: '11111111-1111-4111-8111-111111111111' },
    { name: avatarFile, id: '22222222-2222-4222-8222-222222222222' },
  ];
  const okHandler = createHandler(config, async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body, headers: init?.headers });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
      const body = JSON.parse(String(init?.body));
      deleteOpId = body.p_op_id;
      assert.equal(body.p_user_id, userId);
      assert.match(deleteOpId, /^[0-9a-f-]{36}$/i);
      return Response.json({ allowed: true, avatar_ref: avatarKey });
    }
    if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
      assert.equal(init?.method, 'GET');
      return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
    }
    if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        prefix: `avatars/${userId}`,
        limit: 100,
        offset: 0,
        sortBy: { column: 'name', order: 'asc' },
      });
      return Response.json(remaining);
    }
    if (url.endsWith('/storage/v1/object/profile-avatars')) {
      assert.equal(init?.method, 'DELETE');
      assert.deepEqual(JSON.parse(String(init?.body)), { prefixes: [olderKey, avatarKey] });
      remaining = [];
      return Response.json([]);
    }
    if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_confirm')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { p_user_id: userId, p_op_id: deleteOpId });
      return Response.json({ ok: true });
    }
    if (url.endsWith(`/auth/v1/admin/users/${userId}`)) {
      assert.equal(init?.method, 'DELETE');
      assert.deepEqual(JSON.parse(String(init?.body)), { should_soft_delete: false });
      return Response.json({});
    }
    throw new Error(`Unexpected upstream call: ${url}`);
  });
  const deleted = await okHandler(request('/v1/me', {
    method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
  }));
  assert.equal(deleted.status, 204);
  assert.equal(deleted.headers.get('cache-control'), 'no-store');
  assert.equal(deleted.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.deepEqual(calls.map(c => c.url), [
    `${config.supabaseUrl}/auth/v1/user`,
    `${config.supabaseUrl}/rest/v1/rpc/edge_api_account_deletion_begin`,
    `${config.supabaseUrl}/storage/v1/bucket/profile-avatars`,
    `${config.supabaseUrl}/storage/v1/object/list/profile-avatars`,
    `${config.supabaseUrl}/storage/v1/object/profile-avatars`,
    `${config.supabaseUrl}/storage/v1/object/list/profile-avatars`,
    `${config.supabaseUrl}/rest/v1/rpc/edge_api_account_deletion_confirm`,
    `${config.supabaseUrl}/auth/v1/admin/users/${userId}`,
  ]);

  // If the delete lease expired or editorial access was granted before confirm, abort before Auth Admin.
  for (const [confirmPayload, expectedStatus, expectOpEnd] of [
    [{ ok: false, reason: 'lease_expired' }, 503, true],
    [{ ok: false, reason: 'editorial_account' }, 409, false],
  ]) {
    const confirmCalls = [];
    const confirmRejectHandler = createHandler(config, async (url) => {
      confirmCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: null });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) return Response.json([]);
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_confirm')) {
        return Response.json(confirmPayload);
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Must not call Auth Admin after confirm rejection: ${url}`);
    });
    const res = await confirmRejectHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(res.status, expectedStatus);
    assert.equal(confirmCalls.some(u => u.endsWith('edge_api_avatar_op_end')), expectOpEnd);
  }

  // When Object Versioning is ENABLED or SUSPENDED, list includes noncurrentVersions and
  // deleteMarkers and purges every version and delete marker by exact { path, versionId }.
  for (const versioningStatus of ['ENABLED', 'SUSPENDED']) {
    let versionedRows = [
      { name: olderFile, id: '11111111-1111-4111-8111-111111111111', version: 'v-old-1', archived_at: '2026-10-01T00:00:00Z', is_delete_marker: false },
      { name: olderFile, id: '11111111-1111-4111-8111-111111111112', version: 'v-dm-1', archived_at: null, is_delete_marker: true },
      { name: avatarFile, id: '22222222-2222-4222-8222-222222222222', version: 'v-cur-2', archived_at: null, is_delete_marker: false },
    ];
    let seenDeletePrefixes = null;
    const versionedHandler = createHandler(config, async (url, init) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: avatarKey });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: versioningStatus });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        assert.deepEqual(JSON.parse(String(init?.body)), {
          prefix: `avatars/${userId}`,
          limit: 100,
          offset: 0,
          sortBy: { column: 'name', order: 'asc' },
          noncurrentVersions: 'include',
          deleteMarkers: 'include',
        });
        return Response.json(versionedRows);
      }
      if (url.endsWith('/storage/v1/object/profile-avatars')) {
        seenDeletePrefixes = JSON.parse(String(init?.body)).prefixes;
        versionedRows = [];
        return Response.json([]);
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_confirm')) {
        return Response.json({ ok: true });
      }
      if (url.endsWith(`/auth/v1/admin/users/${userId}`)) return Response.json({});
      throw new Error(`Unexpected upstream call: ${url}`);
    });
    const res = await versionedHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(res.status, 204);
    assert.deepEqual(seenDeletePrefixes, [
      { path: olderKey, versionId: 'v-old-1' },
      { path: olderKey, versionId: 'v-dm-1' },
      { path: avatarKey, versionId: 'v-cur-2' },
    ]);
  }

  // Even when current avatar_ref is a preset or null, orphaned Storage objects under avatars/<userId>
  // are still listed and removed; if Storage has no objects and no current upload, DELETE is skipped;
  // an already-missing avatar_ref (404 on retry) stays idempotent.
  for (const [avatarRef, initialListed, expectedDeletes] of [
    ['preset:aurora', [], null],
    [null, [], null],
    ['preset:aurora', [{ name: olderFile, id: '11111111-1111-4111-8111-111111111111' }], [olderKey]],
    [avatarKey, [], [avatarKey]],
  ]) {
    let listed = [...initialListed];
    let deletedPrefixes = null;
    const retryHandler = createHandler(config, async (url, init) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: avatarRef });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return Response.json(listed);
      }
      if (url.endsWith('/storage/v1/object/profile-avatars')) {
        deletedPrefixes = JSON.parse(String(init?.body)).prefixes;
        listed = [];
        return new Response(null, { status: 404 });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_confirm')) {
        return Response.json({ ok: true });
      }
      if (url.endsWith(`/auth/v1/admin/users/${userId}`)) return Response.json({});
      throw new Error(`Unexpected upstream call: ${url}`);
    });
    const res = await retryHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(res.status, 204);
    assert.deepEqual(deletedPrefixes, expectedDeletes);
  }

  // Paginated listings (>100 files) and nested subfolders are all collected and batch-deleted.
  const page1 = Array.from({ length: 100 }, (_, i) => ({
    name: `${i.toString(16).padStart(32, '0')}.jpg`,
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  }));
  const page2 = [
    { name: `${'c'.repeat(32)}.jpg`, id: '33333333-3333-4333-8333-333333333333' },
    { name: 'nested', id: null },
  ];
  const nestedPage = [
    { name: `${'d'.repeat(32)}.jpg`, id: '44444444-4444-4444-8444-444444444444' },
  ];
  const deleteBatches = [];
  let paginatedCleared = false;
  const paginatedHandler = createHandler(config, async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
      return Response.json({ allowed: true, avatar_ref: null });
    }
    if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
      return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
    }
    if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
      const body = JSON.parse(String(init?.body));
      if (paginatedCleared) return Response.json([]);
      if (body.prefix === `avatars/${userId}` && body.offset === 0) return Response.json(page1);
      if (body.prefix === `avatars/${userId}` && body.offset === 100) return Response.json(page2);
      if (body.prefix === `avatars/${userId}/nested` && body.offset === 0) return Response.json(nestedPage);
      throw new Error(`Unexpected list call: ${JSON.stringify(body)}`);
    }
    if (url.endsWith('/storage/v1/object/profile-avatars')) {
      deleteBatches.push(JSON.parse(String(init?.body)).prefixes);
      if (deleteBatches.length === 2) paginatedCleared = true;
      return Response.json([]);
    }
    if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_confirm')) {
      return Response.json({ ok: true });
    }
    if (url.endsWith(`/auth/v1/admin/users/${userId}`)) return Response.json({});
    throw new Error(`Unexpected upstream call: ${url}`);
  });
  const paginatedRes = await paginatedHandler(request('/v1/me', {
    method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
  }));
  assert.equal(paginatedRes.status, 204);
  assert.equal(deleteBatches.length, 2);
  assert.equal(deleteBatches[0].length, 100);
  assert.deepEqual(deleteBatches[1], [
    `avatars/${userId}/${'c'.repeat(32)}.jpg`,
    `avatars/${userId}/nested/${'d'.repeat(32)}.jpg`,
  ]);

  // Storage bucket/list/delete failures, missing version IDs, or objects persisting after DELETE
  // release the delete lease, surface 503, and preserve the Auth account for retry.
  const logs = [];
  const originalError = console.error;
  console.error = line => logs.push(line);
  try {
    const bucketFailCalls = [];
    const bucketFailHandler = createHandler(config, async (url) => {
      bucketFailCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: null });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return new Response('sensitive-bucket-error', { status: 500 });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Must not proceed after bucket check failure: ${url}`);
    });
    const bucketFailed = await bucketFailHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(bucketFailed.status, 503);
    assert.equal((await bucketFailed.text()).includes('sensitive-bucket-error'), false);
    assert.ok(bucketFailCalls.at(-1)?.endsWith('edge_api_avatar_op_end'));
    assert.match(logs[0], /storage:500:avatar-bucket:status/);

    const unknownVersioningHandler = createHandler(config, async (url) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: null });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'UNKNOWN_MODE' });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Must not proceed on unknown versioning status: ${url}`);
    });
    assert.equal((await unknownVersioningHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }))).status, 503);
    assert.match(logs[1], /storage:200:avatar-bucket:status/);

    const missingVersionHandler = createHandler(config, async (url) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: avatarKey });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'ENABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return Response.json([{ name: avatarFile, id: '22222222-2222-4222-8222-222222222222' }]);
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Must not delete without versionId on versioned bucket: ${url}`);
    });
    assert.equal((await missingVersionHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }))).status, 503);
    assert.match(logs[2], /storage:0:avatar-list:status/);

    const stuckDeleteHandler = createHandler(config, async (url) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: avatarKey });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return Response.json([{ name: avatarFile, id: '22222222-2222-4222-8222-222222222222' }]);
      }
      if (url.endsWith('/storage/v1/object/profile-avatars')) {
        return Response.json([]);
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Auth Admin must not be called if objects remain in Storage: ${url}`);
    });
    assert.equal((await stuckDeleteHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }))).status, 503);
    assert.match(logs[3], /storage:0:avatar-delete:status/);

    const listFailCalls = [];
    const listFailHandler = createHandler(config, async (url) => {
      listFailCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: null });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return new Response('sensitive-list-error', { status: 500 });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Auth Admin must not be called on Storage list failure: ${url}`);
    });
    const listFailed = await listFailHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(listFailed.status, 503);
    const listBody = await listFailed.text();
    assert.equal(listBody.includes('sensitive-list-error'), false);
    assert.equal(listFailCalls.length, 5);
    assert.ok(listFailCalls.at(-1)?.endsWith('edge_api_avatar_op_end'));
    assert.match(logs[4], /storage:500:avatar-list:status/);

    const listBadJsonHandler = createHandler(config, async (url) => {
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: null });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return Response.json({ unexpected: true });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Auth Admin must not be called on malformed Storage list: ${url}`);
    });
    assert.equal((await listBadJsonHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }))).status, 503);
    assert.match(logs[5], /storage:200:avatar-list:status/);

    const storageFailCalls = [];
    const storageFailHandler = createHandler(config, async (url) => {
      storageFailCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: avatarKey });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return Response.json([{ name: avatarFile, id: '22222222-2222-4222-8222-222222222222' }]);
      }
      if (url.endsWith('/storage/v1/object/profile-avatars')) {
        return new Response('sensitive-storage-error', { status: 500 });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Auth Admin must not be called on Storage failure: ${url}`);
    });
    const storageFailed = await storageFailHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(storageFailed.status, 503);
    const storageBody = await storageFailed.text();
    assert.equal(storageBody.includes('sensitive-storage-error'), false);
    assert.equal(storageBody.includes(config.serviceRoleKey), false);
    assert.equal(storageFailCalls.length, 6);
    assert.ok(storageFailCalls.at(-1)?.endsWith('edge_api_avatar_op_end'));
    assert.match(logs[6], /storage:500:avatar-delete:status/);

    const timeoutCalls = [];
    const storageTimeoutHandler = createHandler(config, async (url) => {
      timeoutCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: avatarKey });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return Response.json([{ name: avatarFile, id: '22222222-2222-4222-8222-222222222222' }]);
      }
      if (url.endsWith('/storage/v1/object/profile-avatars')) {
        throw Object.assign(new Error('storage-timeout'), { name: 'TimeoutError' });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Auth Admin must not be called on Storage timeout: ${url}`);
    });
    const timedOut = await storageTimeoutHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(timedOut.status, 503);
    assert.equal(timeoutCalls.length, 6);
    assert.ok(timeoutCalls.at(-1)?.endsWith('edge_api_avatar_op_end'));
    assert.match(logs[7], /storage:0:avatar-delete:timeout/);

    // Definite Auth Admin HTTP 500 releases the delete lease and returns 503 with no leaked details.
    const failedCalls = [];
    let authFailListed = [{ name: avatarFile, id: '22222222-2222-4222-8222-222222222222' }];
    const failHandler = createHandler(config, async (url) => {
      failedCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: avatarKey });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) {
        return Response.json(authFailListed);
      }
      if (url.endsWith('/storage/v1/object/profile-avatars')) {
        authFailListed = [];
        return Response.json([]);
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_confirm')) {
        return Response.json({ ok: true });
      }
      if (url.endsWith(`/auth/v1/admin/users/${userId}`)) {
        return new Response('sensitive-auth-error', { status: 500 });
      }
      if (url.endsWith('/rest/v1/rpc/edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Unexpected upstream call: ${url}`);
    });
    const failed = await failHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(failed.status, 503);
    const bodyText = await failed.text();
    assert.equal(bodyText.includes('sensitive-auth-error'), false);
    assert.equal(bodyText.includes(config.serviceRoleKey), false);
    assert.equal(failedCalls.length, 9);
    assert.ok(failedCalls.at(-1)?.endsWith('edge_api_avatar_op_end'));
    assert.match(logs[8], /auth:500:delete-user:status/);

    // Ambiguous Auth Admin timeout keeps the 60s delete lease active so no upload can race it.
    const authTimeoutCalls = [];
    const authTimeoutHandler = createHandler(config, async (url) => {
      authTimeoutCalls.push(url);
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_begin')) {
        return Response.json({ allowed: true, avatar_ref: null });
      }
      if (url.endsWith('/storage/v1/bucket/profile-avatars')) {
        return Response.json({ id: 'profile-avatars', versioning_status: 'DISABLED' });
      }
      if (url.endsWith('/storage/v1/object/list/profile-avatars')) return Response.json([]);
      if (url.endsWith('/rest/v1/rpc/edge_api_account_deletion_confirm')) {
        return Response.json({ ok: true });
      }
      if (url.endsWith(`/auth/v1/admin/users/${userId}`)) {
        throw Object.assign(new Error('auth-timeout'), { name: 'TimeoutError' });
      }
      throw new Error(`Must not release delete lease early on Auth timeout: ${url}`);
    });
    const authTimedOut = await authTimeoutHandler(request('/v1/me', {
      method: 'DELETE', headers, body: JSON.stringify({ confirm: 'DELETE' }),
    }));
    assert.equal(authTimedOut.status, 503);
    assert.equal(authTimeoutCalls.some(u => u.endsWith('edge_api_avatar_op_end')), false);
    assert.match(logs[9], /auth:0:delete-user:timeout/);
  } finally {
    console.error = originalError;
  }
});

test('only exact API path and method combinations are served', async () => {
  const handler = createHandler(config, () => { throw Error('must not fetch'); });
  assert.equal((await handler(request('/v1/unknown'))).status, 404);
  assert.equal((await handler(request('/health', { method: 'POST' }))).status, 405);
  assert.equal((await handler(new Request('https://one-concept.supabase.co/elsewhere/health'))).status, 404);
});

test('configuration rejects wildcard and unsafe browser origins', () => {
  assert.throws(() => createHandler({ ...config, allowedOrigins: ['*'] }));
  assert.throws(() => createHandler({ ...config, allowedOrigins: ['http://review.example.com'] }));
  assert.throws(() => createHandler({ ...config, contentLowWatermark: 31 }));
  assert.throws(() => createHandler({ ...config, contentReservePerTopic: 0 }));
});
