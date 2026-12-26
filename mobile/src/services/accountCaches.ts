/**
 * The one list of everything cached FOR AN ACCOUNT on this device.
 *
 * Adding a new account-scoped cache? Its clearer belongs here — this list is
 * what sign-out wipes, and a cache missing from it outlives the account
 * (exactly issue #31). Device-scoped stores (theme, the signed-out demo
 * progress) deliberately stay out.
 */

import { achievementCache } from './achievementsApi';
import { invalidateAccountRequests } from '../api/client';
import { clearDailyCache } from './dailyApi';
import { conceptCache } from './conceptApi';
import { clearNotificationPrefsCache } from './notifications';
import { clearProfilePhotoPick } from './profilePhotoPicker';
import { clearSharingCache } from './profileSharing';
import { clearServerStateCache } from './remoteProgressRepository';
import { historyPageCache } from './historyApi';
import { savedCollectionCache } from './savedApi';
import { clearTopicsCache } from './topicsApi';

export async function clearAccountCaches(): Promise<void> {
  invalidateAccountRequests();
  clearSharingCache();
  await Promise.all([
    achievementCache.clear(),
    clearServerStateCache(),
    clearDailyCache(),
    conceptCache.clear(),
    savedCollectionCache.clear(),
    historyPageCache.clear(),
    clearTopicsCache(),
    clearNotificationPrefsCache(),
    clearProfilePhotoPick(),
  ]);
}
