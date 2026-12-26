import { ApiConfigurationError, ApiError, apiRequest } from '../api/client';

export const DELETE_CONFIRMATION_WORD = 'DELETE';

/** Requires the learner to type the exact uppercase confirmation word. */
export function isDeleteConfirmationValid(value: string): boolean {
  return value.trim() === DELETE_CONFIRMATION_WORD;
}

/** Maps API and transport failures into calm, non-technical learner guidance. */
export function deleteAccountErrorMessage(error: unknown): string {
  if (error instanceof ApiConfigurationError) {
    return 'Install the latest app update before deleting your account.';
  }
  if (error instanceof ApiError) {
    if (error.status === 0 && error.detail === 'timeout') {
      return 'The deletion request timed out. Check your connection and try again, or sign out and sign back in to confirm your account status.';
    }
    if (error.status === 0) {
      return 'Could not reach the server. Check your internet connection and try again.';
    }
    if (error.status === 401 || error.status === 403) {
      return 'Your session needs attention. Sign in again, then retry deleting your account.';
    }
    if (error.status === 409) {
      if (typeof error.detail === 'string' && error.detail.trim()) {
        return error.detail.trim();
      }
      return 'This account cannot be deleted in the app. Contact contact@codingmoves.com for help.';
    }
    if (error.status === 429) {
      return 'Too many requests. Please wait a moment and try again.';
    }
    if (error.status >= 500) {
      return 'Account deletion is temporarily unavailable. Your account was not deleted. Please try again later.';
    }
  }
  return 'Could not delete your account right now. Please try again later.';
}

/**
 * Permanently deletes the signed-in account on the server.
 *
 * `expectedUserId` guarantees this destructive call never borrows a replacement
 * account token if the session changes while waiting for a token.
 */
export async function requestAccountDeletion(expectedUserId: string): Promise<void> {
  await apiRequest<void>('/v1/me', {
    method: 'DELETE',
    expectedUserId,
    body: { confirm: DELETE_CONFIRMATION_WORD },
    rateLimitScope: 'request',
    timeoutMs: 30_000,
  });
}

export interface AccountDeletionDeps {
  requestDeletion: (expectedUserId: string) => Promise<void>;
  clearCaches: () => Promise<void>;
  signOutLocal: () => Promise<unknown>;
}

/**
 * Deletes the account on the server first; local caches and session are cleared
 * only after the server confirms deletion so a failed request never leaves the
 * learner thinking their account was deleted when it still exists.
 */
export async function performAccountDeletion(
  userId: string | undefined,
  deps: AccountDeletionDeps,
): Promise<void> {
  if (!userId) {
    throw new ApiError(401, 'Session unavailable');
  }
  await deps.requestDeletion(userId);
  await deps.clearCaches().catch(() => {});
  await deps.signOutLocal();
}
