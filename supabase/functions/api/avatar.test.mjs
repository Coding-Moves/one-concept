import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from './handler.ts';
import { inspectAvatar, AvatarInputError } from './avatar_image.ts';

const userId = 'b5a94932-62e0-4780-91c7-af48b93e27ab';
const config = {
  supabaseUrl: 'https://one-concept.supabase.co',
  anonKey: 'public-anon-key',
  serviceRoleKey: 'private-service-key',
  allowedOrigins: [],
};
const request = (path, init = {}) =>
  new Request('https://one-concept.supabase.co/functions/v1/api' + path, init);

test('avatar upload and removal save private keys and clean old objects', async () => {
  const calls = [];
  const old = 'avatars/' + userId + '/' + 'a'.repeat(32) + '.jpg';
  const normalized = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const handler = createHandler(config, async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.includes('/storage/v1/object/sign/')) {
      const key = url.split('/profile-avatars/')[1];
      return Response.json({ signedURL: '/object/sign/profile-avatars/' + key + '?token=short' });
    }
    if (url.endsWith('edge_api_avatar_upload_begin')) {
      return Response.json({ allowed: true });
    }
    if (url.endsWith('edge_api_avatar_op_end')) {
      return Response.json(true);
    }
    if (url.endsWith('edge_api_set_avatar')) {
      const key = JSON.parse(init.body).p_avatar_key;
      return Response.json({ state: { avatar_ref: key }, old_avatar_ref: old });
    }
    return Response.json({ ok: true });
  }, async () => normalized);
  const auth = { authorization: 'Bearer user-token' };
  const put = await handler(request('/v1/me/avatar?compact=true', {
    method: 'PUT', headers: { ...auth, 'content-type': 'image/png' },
    body: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
  }));
  assert.equal(put.status, 200);
  const result = await put.json();
  assert.match(result.avatar_ref, new RegExp('^avatars/' + userId + '/[a-f0-9]{32}[.]jpg$'));
  assert.match(result.avatar_url, /token=short$/);
  const beginIndex = calls.findIndex(call => call.url.endsWith('edge_api_avatar_upload_begin'));
  const uploadIndex = calls.findIndex(call => call.url.includes('/object/profile-avatars/avatars/'));
  const endIndex = calls.findIndex(call => call.url.endsWith('edge_api_avatar_op_end'));
  assert.ok(beginIndex >= 0 && uploadIndex > beginIndex && endIndex > uploadIndex);
  assert.equal(JSON.parse(calls[beginIndex].init.body).p_op_id, JSON.parse(calls[endIndex].init.body).p_op_id);
  const upload = calls[uploadIndex];
  assert.equal(upload.init.method, 'POST');
  assert.equal(upload.init.headers['content-type'], 'image/jpeg');
  assert.deepEqual(new Uint8Array(await upload.init.body.arrayBuffer()), normalized);
  assert.equal(JSON.parse(calls.find(call => call.url.endsWith('edge_api_set_avatar')).init.body).p_compact, true);
  const cleanup = calls.find(call => call.init.method === 'DELETE');
  assert.deepEqual(JSON.parse(cleanup.init.body).prefixes, [old]);
  const removed = await handler(request('/v1/me/avatar', { method: 'DELETE', headers: auth }));
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).avatar_ref, null);
  assert.equal(calls.filter(call => call.url.endsWith('edge_api_set_avatar')).length, 2);
  assert.equal((await handler(request('/v1/me/avatar', {
    method: 'GET', headers: auth }))).status, 405);
});

test('avatar storage failures return an incident without changing the profile', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', line => logs.push(line));
  let avatarWrites = 0;
  let opEnded = 0;
  const handler = createHandler(config, async (url) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('edge_api_avatar_upload_begin')) return Response.json({ allowed: true });
    if (url.endsWith('edge_api_avatar_op_end')) { opEnded++; return Response.json(true); }
    if (url.includes('/storage/v1/object/profile-avatars/')) return Response.json({}, { status: 404 });
    if (url.endsWith('edge_api_set_avatar')) avatarWrites++;
    return Response.json({});
  }, async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
  const result = await handler(request('/v1/me/avatar', {
    method: 'PUT', headers: { authorization: 'Bearer user-token', 'content-type': 'image/jpeg' },
    body: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
  }));
  assert.equal(result.status, 503);
  assert.equal(avatarWrites, 0);
  assert.equal(opEnded, 1);
  assert.match(result.headers.get('x-incident-id'), /^[a-f0-9]{32}$/);
  assert.equal((await result.json()).error.code, 'service_unavailable');
  assert.match(logs[0], /storage:404:avatar-upload:status/);
  assert.doesNotMatch(logs[0], new RegExp(userId));
});

test('avatar writes reject with 409 during account deletion and keep lease on upload timeout', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', line => logs.push(line));
  const auth = { authorization: 'Bearer user-token' };

  // Active deletion blocks upload before touching Storage.
  const blockedCalls = [];
  const blockedHandler = createHandler(config, async (url) => {
    blockedCalls.push(url);
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('edge_api_avatar_upload_begin')) {
      return Response.json({ allowed: false, reason: 'account_deleting' });
    }
    throw new Error('Must not touch Storage or commit during deletion: ' + url);
  }, async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
  const blockedPut = await blockedHandler(request('/v1/me/avatar', {
    method: 'PUT', headers: { ...auth, 'content-type': 'image/jpeg' },
    body: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
  }));
  assert.equal(blockedPut.status, 409);
  assert.equal(blockedCalls.length, 2);

  // If deletion begins before edge_api_set_avatar commits, roll back uploaded object and return 409.
  const raceCalls = [];
  const raceHandler = createHandler(config, async (url, init) => {
    raceCalls.push({ url, method: init?.method, body: init?.body });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('edge_api_avatar_upload_begin')) return Response.json({ allowed: true });
    if (url.includes('/storage/v1/object/profile-avatars/avatars/')) return Response.json({ Key: 'ok' });
    if (url.endsWith('edge_api_set_avatar')) return Response.json({ error: 'account_deleting' });
    if (url.endsWith('/storage/v1/object/profile-avatars') && init?.method === 'DELETE') {
      return Response.json([]);
    }
    if (url.endsWith('edge_api_avatar_op_end')) return Response.json(true);
    throw new Error('Unexpected call: ' + url);
  }, async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
  const racedPut = await raceHandler(request('/v1/me/avatar', {
    method: 'PUT', headers: { ...auth, 'content-type': 'image/jpeg' },
    body: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
  }));
  assert.equal(racedPut.status, 409);
  assert.ok(raceCalls.some(c => c.url.endsWith('/storage/v1/object/profile-avatars') && c.method === 'DELETE'));
  assert.ok(raceCalls.some(c => c.url.endsWith('edge_api_avatar_op_end')));

  // DELETE /v1/me/avatar also returns 409 when deletion is in progress.
  const blockedDelete = await raceHandler(request('/v1/me/avatar', { method: 'DELETE', headers: auth }));
  assert.equal(blockedDelete.status, 409);

  // Ambiguous Storage upload timeout keeps the upload lease active until expiry (no op_end)
  // while attempting best-effort cleanup of the target key.
  const timeoutCalls = [];
  const timeoutHandler = createHandler(config, async (url, init) => {
    timeoutCalls.push({ url, method: init?.method });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.endsWith('edge_api_avatar_upload_begin')) return Response.json({ allowed: true });
    if (url.includes('/storage/v1/object/profile-avatars/avatars/')) {
      throw Object.assign(new Error('upload-timeout'), { name: 'TimeoutError' });
    }
    if (url.endsWith('/storage/v1/object/profile-avatars') && init?.method === 'DELETE') {
      return Response.json([]);
    }
    throw new Error('Must not release lease early on upload timeout: ' + url);
  }, async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
  const timedOut = await timeoutHandler(request('/v1/me/avatar', {
    method: 'PUT', headers: { ...auth, 'content-type': 'image/jpeg' },
    body: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
  }));
  assert.equal(timedOut.status, 503);
  assert.ok(timeoutCalls.some(c => c.url.endsWith('/storage/v1/object/profile-avatars') && c.method === 'DELETE'));
  assert.equal(timeoutCalls.some(c => c.url.endsWith('edge_api_avatar_op_end')), false);
  assert.match(logs[0], /storage:0:avatar-upload:timeout/);
});

test('avatar preserves uploaded object on ambiguous set_avatar RPC failure and rolls back on definite rejection', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', line => logs.push(line));
  const auth = { authorization: 'Bearer user-token' };

  // Timeout, network error, or 5xx from edge_api_set_avatar may have committed profiles.avatar_url:
  // preserve the uploaded Storage object and still release the upload lease.
  for (const mode of ['timeout', 'status503', 'badState']) {
    const calls = [];
    const handler = createHandler(config, async (url, init) => {
      calls.push({ url, method: init?.method });
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('edge_api_avatar_upload_begin')) return Response.json({ allowed: true });
      if (url.includes('/storage/v1/object/profile-avatars/avatars/')) return Response.json({ Key: 'ok' });
      if (url.endsWith('edge_api_set_avatar')) {
        if (mode === 'timeout') throw Object.assign(new Error('rpc-timeout'), { name: 'TimeoutError' });
        if (mode === 'status503') return new Response('gateway-error', { status: 503 });
        return Response.json({ state: null });
      }
      if (url.endsWith('edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Must not delete uploaded object on ${mode}: ${url}`);
    }, async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
    const res = await handler(request('/v1/me/avatar', {
      method: 'PUT', headers: { ...auth, 'content-type': 'image/jpeg' },
      body: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
    }));
    assert.equal(res.status, 503);
    assert.equal(calls.some(c => c.url.endsWith('/storage/v1/object/profile-avatars') && c.method === 'DELETE'), false);
    assert.ok(calls.some(c => c.url.endsWith('edge_api_avatar_op_end')));
  }

  // Definite non-commit (400 HTTP error, null profile, or invalid payload) rolls back the uploaded object.
  for (const mode of ['status400', 'nullProfile', 'invalidError']) {
    const calls = [];
    const handler = createHandler(config, async (url, init) => {
      calls.push({ url, method: init?.method });
      if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
      if (url.endsWith('edge_api_avatar_upload_begin')) return Response.json({ allowed: true });
      if (url.includes('/storage/v1/object/profile-avatars/avatars/')) return Response.json({ Key: 'ok' });
      if (url.endsWith('edge_api_set_avatar')) {
        if (mode === 'status400') return new Response('bad-request', { status: 400 });
        if (mode === 'nullProfile') return Response.json(null);
        return Response.json({ error: 'invalid' });
      }
      if (url.endsWith('/storage/v1/object/profile-avatars') && init?.method === 'DELETE') {
        return Response.json([]);
      }
      if (url.endsWith('edge_api_avatar_op_end')) return Response.json(true);
      throw new Error(`Unexpected call on ${mode}: ${url}`);
    }, async () => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]));
    const res = await handler(request('/v1/me/avatar', {
      method: 'PUT', headers: { ...auth, 'content-type': 'image/jpeg' },
      body: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
    }));
    assert.equal(res.status, 503);
    assert.ok(calls.some(c => c.url.endsWith('/storage/v1/object/profile-avatars') && c.method === 'DELETE'));
    assert.ok(calls.some(c => c.url.endsWith('edge_api_avatar_op_end')));
  }
});

test('avatar normalization failures are distinguishable from Storage failures', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', line => logs.push(line));
  let storageCalls = 0;
  const handler = createHandler(config, async (url) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: userId });
    if (url.includes('/storage/v1/')) storageCalls++;
    return Response.json({});
  }, async () => { throw new Error('WASM unavailable'); });
  const result = await handler(request('/v1/me/avatar', {
    method: 'PUT', headers: { authorization: 'Bearer user-token', 'content-type': 'image/jpeg' },
    body: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
  }));
  assert.equal(result.status, 503);
  assert.equal(storageCalls, 0);
  assert.match(logs[0], /image:0:avatar-normalize:status/);
  assert.doesNotMatch(logs[0], /WASM unavailable/);
});

test('avatar rejects invalid and oversized uploads before storage', async () => {
  const calls = [];
  const handler = createHandler(config, async (url) => {
    calls.push(url);
    return url.endsWith('/auth/v1/user') ? Response.json({ id: userId }) : Response.json({});
  }, async () => { throw new AvatarInputError(422, 'Invalid photo'); });
  const auth = { authorization: 'Bearer user-token' };
  const wrong = await handler(request('/v1/me/avatar', {
    method: 'PUT', headers: { ...auth, 'content-type': 'application/octet-stream' },
    body: Uint8Array.from([1]),
  }));
  assert.equal(wrong.status, 415);
  const invalid = await handler(request('/v1/me/avatar', {
    method: 'PUT', headers: { ...auth, 'content-type': 'image/png' },
    body: Uint8Array.from([1]),
  }));
  assert.equal(invalid.status, 422);
  const large = await handler(request('/v1/me/avatar', {
    method: 'PUT', headers: { ...auth, 'content-type': 'image/png' },
    body: new Uint8Array(5 * 1024 * 1024 + 1),
  }));
  assert.equal(large.status, 413);
  assert.equal(calls.filter(url => url.includes('/storage/')).length, 0);
});

test('avatar headers reject huge dimensions and mismatched image types', () => {
  const png = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQI12P4////fwAJ+wP90YOM8AAAAABJRU5ErkJggg==',
    'base64'));
  assert.doesNotThrow(() => inspectAvatar(png, 'image/png'));
  assert.throws(() => inspectAvatar(png, 'image/jpeg'), AvatarInputError);
  const huge = new Uint8Array(png);
  huge.set([0, 0, 0x20, 0], 16);
  huge.set([0, 0, 0x20, 0], 20);
  assert.throws(() => inspectAvatar(huge, 'image/png'), error =>
    error instanceof AvatarInputError && error.status === 422);
  const nineMegapixels = new Uint8Array(png);
  nineMegapixels.set([0, 0, 0x0b, 0xb8], 16);
  nineMegapixels.set([0, 0, 0x0b, 0xb8], 20);
  assert.throws(() => inspectAvatar(nineMegapixels, 'image/png'), error =>
    error instanceof AvatarInputError && /8 million pixels/.test(error.message));
  const jpeg = new Uint8Array(21);
  jpeg.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x13, 0x88, 0x13, 0x88]);
  assert.doesNotThrow(() => inspectAvatar(jpeg, 'image/jpeg'));
});
