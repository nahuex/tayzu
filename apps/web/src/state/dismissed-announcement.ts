/**
 * The dismissed announcement of the organization (047 design D6): the version of the
 * appearance whose banner the user closed, in `sessionStorage` under
 * `tayzu.dismissedAnnouncement`, so it survives a reload. It ends with the session: two
 * organizations can have a banner of the same version, so nothing of it may be left when
 * another session starts in the same tab. Storage that throws never breaks the app: the
 * banner then comes back on a reload.
 */
export const DISMISSED_ANNOUNCEMENT_KEY = 'tayzu.dismissedAnnouncement';

/** The stored version, as the text `storeDismissedAnnouncement` wrote. */
export function readDismissedAnnouncement(): string | null {
  try {
    return window.sessionStorage.getItem(DISMISSED_ANNOUNCEMENT_KEY);
  } catch {
    return null;
  }
}

export function storeDismissedAnnouncement(version: string): void {
  try {
    window.sessionStorage.setItem(DISMISSED_ANNOUNCEMENT_KEY, version);
  } catch {
    // Storage unavailable: the banner stays closed until a reload.
  }
}

export function clearDismissedAnnouncement(): void {
  try {
    window.sessionStorage.removeItem(DISMISSED_ANNOUNCEMENT_KEY);
  } catch {
    // Storage unavailable: nothing was stored.
  }
}
