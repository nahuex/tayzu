/**
 * The session-bound client stores (design D12, State, and Q69). Sign-out and an
 * `unauthenticated` answer reset them, after clearing the query cache. Theme and locale
 * are device preferences, not session state, and stay.
 */
import { clearBlueprintDraft } from './blueprint-draft.js';
import { clearDismissedAnnouncement } from './dismissed-announcement.js';
import { startNextSession } from './session-cache.js';
import { resetStepUpStore } from './step-up.js';

export function resetSessionStores(): void {
  // An open step-up dialog closes, the call waiting on it fails as cancelled, and a
  // pending step-up return notice is dropped.
  resetStepUpStore();
  // The next session may belong to another organization, with a banner of the same version.
  clearDismissedAnnouncement();
  // What somebody wrote is only for them.
  clearBlueprintDraft();
  // A save that is still on its way no longer writes its answer to the query cache.
  startNextSession();
}
