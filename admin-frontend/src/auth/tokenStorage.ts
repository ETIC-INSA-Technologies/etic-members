/**
 * Token storage.
 *
 * The bearer token (a Google ID token in real mode, or a mock JWT-like
 * payload in mock mode — see ARCHITECTURE.md §6) is kept in memory for the
 * lifetime of the tab and mirrored into `sessionStorage` only so a page
 * refresh doesn't force a re-login. It is never written to `localStorage`
 * and never persists across browser restarts (sessionStorage is cleared
 * when the tab/window closes).
 */

const STORAGE_KEY = "etic_admin_token";

let inMemoryToken: string | null = null;

export function getToken(): string | null {
  if (inMemoryToken) return inMemoryToken;
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored) inMemoryToken = stored;
    return inMemoryToken;
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  inMemoryToken = token;
  try {
    sessionStorage.setItem(STORAGE_KEY, token);
  } catch {
    // sessionStorage unavailable (e.g. private mode) — memory-only fallback.
  }
}

export function clearToken(): void {
  inMemoryToken = null;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
