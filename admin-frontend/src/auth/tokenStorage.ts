/**
 * Token storage.
 *
 * The bearer token is an ETIC session token issued by our backend (see
 * backend/app/auth/session.py). It is held in memory for the lifetime of the
 * tab and mirrored into exactly one Web Storage area, chosen at login:
 *
 * - `sessionStorage` (default) — survives a page refresh, dies with the tab.
 * - `localStorage` (only when the user ticks "Rester connecté") — survives a
 *   browser restart, up to the token's own 30-day expiry.
 *
 * Persisting to `localStorage` is what makes a long session possible, and it is
 * also what exposes the token to XSS: any script running on this origin can read
 * it. That is the accepted trade-off of "remember me" in a SPA, and the reason
 * the choice belongs to the user rather than to the default.
 */

const STORAGE_KEY = "etic_admin_token";

let inMemoryToken: string | null = null;

/** Both areas, in read-precedence order. Access is guarded: Web Storage throws in
 * some private-browsing modes, where we degrade to a memory-only session. */
function storages(): Storage[] {
  const found: Storage[] = [];
  try {
    found.push(sessionStorage);
  } catch {
    /* unavailable */
  }
  try {
    found.push(localStorage);
  } catch {
    /* unavailable */
  }
  return found;
}

export function getToken(): string | null {
  if (inMemoryToken) return inMemoryToken;
  for (const store of storages()) {
    try {
      const stored = store.getItem(STORAGE_KEY);
      if (stored) {
        inMemoryToken = stored;
        return inMemoryToken;
      }
    } catch {
      /* keep probing the next area */
    }
  }
  return null;
}

/**
 * Store the session token. `persist` mirrors the "Rester connecté" checkbox.
 *
 * Clears the *other* area first, so downgrading from a remembered session to a
 * per-tab one cannot leave a readable copy behind in `localStorage`.
 */
export function setToken(token: string, { persist = false }: { persist?: boolean } = {}): void {
  inMemoryToken = token;
  clearStoredToken();
  try {
    (persist ? localStorage : sessionStorage).setItem(STORAGE_KEY, token);
  } catch {
    // Web Storage unavailable (e.g. private mode) — memory-only fallback.
  }
}

export function clearToken(): void {
  inMemoryToken = null;
  clearStoredToken();
}

function clearStoredToken(): void {
  for (const store of storages()) {
    try {
      store.removeItem(STORAGE_KEY);
    } catch {
      /* nothing to clear here */
    }
  }
}
