import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mailSetupStatus, sendEditorialMail } from './editorial_mail.ts';

const batch = { id: '11111111-1111-4111-8111-111111111111',
  recipient_email: 'reviewer@example.test',
  subject: 'One Concept: assigned lessons to review',
  body: 'One lesson to review.\nhttps://review.example.test/?view=review&kind=revisions&id=22222222-2222-4222-8222-222222222222' };
const config = { enabled: true, environment: 'production', testRecipients: new Set(),
  dashboardOrigin: 'https://review.example.test',
  allowedOrigins: new Set(['https://review.example.test']), from: 'editor@example.test',
  clientId: 'test-client', clientSecret: 'test-secret', refreshToken: 'test-refresh' };

test('Gmail OAuth then MIME send succeeds without leaking credentials into body', async () => {
  const calls = [];
  const result = await sendEditorialMail(async (url, options) => {
    calls.push({ url, options });
    return url.includes('oauth2.googleapis.com')
      ? Response.json({ access_token: 'test-access' })
      : Response.json({ id: 'gmail-message-id' });
  }, batch, config);
  assert.deepEqual(result, { state: 'sent', code: null });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.headers.authorization, 'Bearer test-access');
  const raw = JSON.parse(calls[1].options.body).raw;
  assert.equal(raw.includes('test-secret'), false);
  const mime = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
  assert.match(mime, /Message-ID: <11111111-1111-4111-8111-111111111111@example.test>/);
  const html = atob(mime.split('Content-Type: text/html; charset=UTF-8')[1].split('\r\n\r\n')[1].split('\r\n')[0]);
  assert.match(html, /src="https:\/\/review.example.test\/one-concept-icon.png"/);
  assert.match(html, /by <a href="https:\/\/codingmoves.com\/products\/"/);
});

test('expired OAuth token is terminal; temporary OAuth failure retries', async () => {
  const invalid = await sendEditorialMail(async () => new Response('', { status: 401 }), batch, config);
  assert.deepEqual(invalid, { state: 'failed', code: 'sender_authorization' });
  const temporary = await sendEditorialMail(async () => new Response('', { status: 503 }), batch, config);
  assert.deepEqual(temporary, { state: 'pending', code: 'provider_temporary' });
});

test('unknown Gmail acceptance is terminal until an operator checks the outcome', async () => {
  const result = await sendEditorialMail(async url => {
    if (url.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'token' });
    throw new Error('timeout');
  }, batch, config);
  assert.deepEqual(result, { state: 'failed', code: 'delivery_unknown' });
  const serverError = await sendEditorialMail(async url => url.includes('oauth2.googleapis.com')
    ? Response.json({ access_token: 'token' }) : new Response('', { status: 503 }), batch, config);
  assert.deepEqual(serverError, { state: 'failed', code: 'delivery_unknown' });
  const missingReceipt = await sendEditorialMail(async url => url.includes('oauth2.googleapis.com')
    ? Response.json({ access_token: 'token' }) : Response.json({}), batch, config);
  assert.deepEqual(missingReceipt, { state: 'failed', code: 'delivery_unknown' });
});

test('a known Gmail rate limit and a pre-send token timeout remain retryable', async () => {
  const rateLimit = await sendEditorialMail(async url => url.includes('oauth2.googleapis.com')
    ? Response.json({ access_token: 'token' }) : new Response('', { status: 429 }), batch, config);
  assert.deepEqual(rateLimit, { state: 'pending', code: 'provider_temporary' });
  const tokenTimeout = await sendEditorialMail(async () => { throw new Error('token timeout'); },
    batch, config);
  assert.deepEqual(tokenTimeout, { state: 'pending', code: 'provider_temporary' });
});

test('staging rejects recipient outside explicit test list before provider I/O', async () => {
  const stage = { ...config, environment: 'staging', testRecipients: new Set(['other@example.test']) };
  const result = await sendEditorialMail(async () => { throw new Error('must not call provider'); }, batch, stage);
  assert.deepEqual(result, { state: 'failed', code: 'staging_blocked' });
  assert.equal(mailSetupStatus({ ...stage, testRecipients: new Set() }), 'test_recipients_required');
});

test('staging email identifies itself and has no live review button', async () => {
  const stage = { ...config, environment: 'staging',
    testRecipients: new Set([batch.recipient_email]) };
  let mime = '';
  const result = await sendEditorialMail(async (url, options) => {
    if (url.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'token' });
    const raw = JSON.parse(options.body).raw;
    mime = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
    return Response.json({ id: 'gmail-message-id' });
  }, batch, stage);
  assert.equal(result.state, 'sent');
  assert.equal(mime.includes('STAGING DELIVERY TEST'), false); // MIME parts are base64 encoded.
  const htmlPart = mime.split('Content-Type: text/html; charset=UTF-8')[1];
  const html = atob(htmlPart.split('\r\n\r\n')[1].split('\r\n')[0]);
  assert.match(html, /STAGING DELIVERY TEST/);
  assert.match(html, /by <a href="https:\/\/codingmoves.com\/products\/"/);
  assert.equal(html.includes('Open assigned lesson'), false);
});

test('Resend delivery sends Coding Moves branded HTML for assignments and low-supply alerts', async () => {
  const resendConfig = {
    ...config,
    clientId: '',
    clientSecret: '',
    refreshToken: '',
    resendApiKey: 're_test_key_123',
  };
  assert.equal(mailSetupStatus(resendConfig), 'ready');
  const calls = [];
  const result = await sendEditorialMail(async (url, options) => {
    calls.push({ url, options });
    return Response.json({ id: 'resend-msg-1' });
  }, batch, resendConfig);
  assert.deepEqual(result, { state: 'sent', code: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].options.headers.authorization, 'Bearer re_test_key_123');
  assert.equal(calls[0].options.headers['Idempotency-Key'], `editorial-batch-${batch.id}`);
  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.from, 'editor@example.test');
  assert.deepEqual(payload.to, ['reviewer@example.test']);
  assert.match(payload.html, /#171923/);
  assert.match(payload.html, /Open assigned lesson 1/);

  const lowSupplyBatch = {
    id: '33333333-3333-4333-8333-333333333333',
    recipient_email: 'reviewer@example.test',
    subject: 'One Concept: low lesson supply alert',
    body: 'The following topic(s) currently have very few published lessons (5 or fewer):\n\n- Linear Algebra: 2 published lesson(s)\n\nhttps://review.example.test/?view=queue',
  };
  const lowResult = await sendEditorialMail(async (url, options) => {
    calls.push({ url, options });
    return Response.json({ id: 'resend-msg-2' });
  }, lowSupplyBatch, resendConfig);
  assert.deepEqual(lowResult, { state: 'sent', code: null });
  const lowPayload = JSON.parse(calls[1].options.body);
  assert.match(lowPayload.html, /Topics running low on lessons/);
  assert.match(lowPayload.html, /Open review queue/);
});

test('Resend rate limit retries and invalid API key fails terminally', async () => {
  const resendConfig = {
    ...config,
    clientId: '',
    clientSecret: '',
    refreshToken: '',
    resendApiKey: 're_test_key_123',
  };
  const rateLimit = await sendEditorialMail(async () => new Response('', { status: 429 }), batch, resendConfig);
  assert.deepEqual(rateLimit, { state: 'pending', code: 'provider_temporary' });
  const unauthorized = await sendEditorialMail(async () => new Response('', { status: 401 }), batch, resendConfig);
  assert.deepEqual(unauthorized, { state: 'failed', code: 'sender_authorization' });
});
