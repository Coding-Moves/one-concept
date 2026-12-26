import './helpers/resolve-ts.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example.org';
const {
  ApiConfigurationError,
  ApiError,
  invalidateAccountRequests,
  setTokenProvider,
} = await import('../src/api/client.ts');
const {
  DELETE_CONFIRMATION_WORD,
  deleteAccountErrorMessage,
  isDeleteConfirmationValid,
  performAccountDeletion,
  requestAccountDeletion,
} = await import('../src/services/accountDeletion.ts');

test('delete confirmation requires exact uppercase DELETE (ignoring outer spaces)', () => {
  assert.equal(DELETE_CONFIRMATION_WORD, 'DELETE');
  assert.equal(isDeleteConfirmationValid('DELETE'), true);
  assert.equal(isDeleteConfirmationValid('  DELETE  '), true);
  assert.equal(isDeleteConfirmationValid('delete'), false);
  assert.equal(isDeleteConfirmationValid('Delete'), false);
  assert.equal(isDeleteConfirmationValid('DELET'), false);
  assert.equal(isDeleteConfirmationValid('DELETE!'), false);
  assert.equal(isDeleteConfirmationValid(''), false);
});

test('requestAccountDeletion sends DELETE /v1/me with bearer token, expected user, and confirmation JSON', async (t) => {
  invalidateAccountRequests();
  let seenExpectedUserId;
  setTokenProvider(async (expectedUserId) => {
    seenExpectedUserId = expectedUserId;
    return 'account-token';
  });
  let seenRequest;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seenRequest = { url, init };
    return new Response(null, { status: 204 });
  });

  await requestAccountDeletion('user-123');
  assert.equal(seenExpectedUserId, 'user-123');
  assert.equal(seenRequest.url, 'https://api.example.org/v1/me');
  assert.equal(seenRequest.init.method, 'DELETE');
  assert.equal(seenRequest.init.headers.Authorization, 'Bearer account-token');
  assert.equal(seenRequest.init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(seenRequest.init.body), { confirm: 'DELETE' });
});

test('performAccountDeletion never clears caches or signs out if server deletion fails', async () => {
  let cleared = 0;
  let signedOut = 0;
  await assert.rejects(
    performAccountDeletion('user-123', {
      requestDeletion: async () => {
        throw new ApiError(503, 'Request failed: 503');
      },
      clearCaches: async () => { cleared += 1; },
      signOutLocal: async () => { signedOut += 1; },
    }),
    (error) => error instanceof ApiError && error.status === 503,
  );
  assert.equal(cleared, 0);
  assert.equal(signedOut, 0);

  await assert.rejects(
    performAccountDeletion(undefined, {
      requestDeletion: async () => { throw new Error('must not run'); },
      clearCaches: async () => { cleared += 1; },
      signOutLocal: async () => { signedOut += 1; },
    }),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(cleared, 0);
  assert.equal(signedOut, 0);
});

test('performAccountDeletion clears local caches and signs out after server confirms deletion', async () => {
  const order = [];
  await performAccountDeletion('user-123', {
    requestDeletion: async (uid) => { order.push(`delete:${uid}`); },
    clearCaches: async () => { order.push('clear'); },
    signOutLocal: async () => { order.push('signout'); },
  });
  assert.deepEqual(order, ['delete:user-123', 'clear', 'signout']);
});

test('deleteAccountErrorMessage maps offline, timeout, auth, editorial 409, rate limit, and server errors', () => {
  assert.match(deleteAccountErrorMessage(new ApiConfigurationError()), /update/i);
  assert.match(deleteAccountErrorMessage(new ApiError(0, 'timeout', 'timeout')), /timed out/i);
  assert.match(deleteAccountErrorMessage(new ApiError(0, 'offline')), /internet connection/i);
  assert.match(deleteAccountErrorMessage(new ApiError(401, 'auth')), /Sign in again/i);
  assert.equal(
    deleteAccountErrorMessage(new ApiError(409, 'conflict', 'Editorial accounts cannot be self-deleted.')),
    'Editorial accounts cannot be self-deleted.',
  );
  assert.match(deleteAccountErrorMessage(new ApiError(409, 'conflict')), /contact@codingmoves\.com/);
  assert.match(deleteAccountErrorMessage(new ApiError(429, 'rate')), /wait a moment/i);
  assert.match(deleteAccountErrorMessage(new ApiError(503, 'server')), /temporarily unavailable/i);
  assert.match(deleteAccountErrorMessage(new Error('unexpected')), /Could not delete/i);
});
