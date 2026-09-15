/**
 * Token storage — and its propagation across the tabs of one browser.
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
 *
 * ## Partage entre onglets
 *
 * Web Storage seul ne suffit pas : `sessionStorage` est **propre à chaque onglet**, donc une
 * session non « remembered » ouverte dans un onglet n'existe pas dans les autres. C'est ce qui
 * cassait la fenêtre « Session expirée » (se reconnecter dans un nouvel onglet laissait le jeton
 * dans le `sessionStorage` de *ce* nouvel onglet, invisible pour l'onglet d'origine) et laissait
 * deux comptes coexister dans deux onglets — c'est ce partage qui fait reprendre l'onglet d'origine
 * quand on se reconnecte dans un autre.
 *
 * On diffuse donc les évènements de session sur un `BroadcastChannel` partagé par tous les onglets
 * de l'origine : une connexion propage le jeton, une déconnexion explicite la propage aussi, et un
 * onglet qui démarre sans jeton en réclame un aux autres (handshake). Résultat : un seul compte
 * connecté à la fois dans le navigateur, tous les onglets synchronisés. Le canal ne *persiste*
 * rien — il ne fait que relayer entre onglets vivants ; la persistance reste celle du Web Storage
 * ci-dessus, donc la propriété « meurt à la fermeture du navigateur » d'une session non-remembered
 * est conservée.
 */

const STORAGE_KEY = "etic_admin_token";
const CHANNEL_NAME = "etic-admin:session";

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

/** Whether the current token lives in `localStorage` (a "remember me" session). Drives which
 * area a peer adopting the token should mirror it into, so a remembered session stays
 * remembered in every tab. */
function isPersisted(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/** Write the token into memory + the chosen Web Storage area, clearing the other so a downgrade
 * from remembered to per-tab leaves no readable copy behind. Does **not** broadcast — used both by
 * the local login path (which broadcasts separately) and by peer adoption (which must not echo). */
function storeToken(token: string, persist: boolean): void {
  inMemoryToken = token;
  clearStoredToken();
  try {
    (persist ? localStorage : sessionStorage).setItem(STORAGE_KEY, token);
  } catch {
    // Web Storage unavailable (e.g. private mode) — memory-only fallback.
  }
}

/**
 * Store the session token from a login in *this* tab. `persist` mirrors the "Rester connecté"
 * checkbox. Broadcasts the token so the other tabs of this browser adopt the same session.
 */
export function setToken(token: string, { persist = false }: { persist?: boolean } = {}): void {
  storeToken(token, persist);
  postMessage({ type: "token", token, persist });
}

/**
 * Forget the token in this tab, silently — **no** broadcast. Used by the 401 path
 * (api/client.ts): an expired token is dead in every tab, but each tab must discover its own
 * expiry and show its own "Session expirée" dialog rather than being yanked to /login (which
 * would drop unsaved work). Explicit logout uses {@link broadcastLogout} instead.
 */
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

// --- Cross-tab channel ---------------------------------------------------------------------

type SessionMessage =
  | { type: "token"; token: string; persist: boolean }
  | { type: "logout" }
  | { type: "request" };

interface SessionHandlers {
  /** A peer tab logged in (or answered our request): the token is already stored locally when
   * this fires, so the handler only has to react (reload /me, resume an expired session…). */
  onToken: (token: string) => void;
  /** A peer tab logged out explicitly: this browser's session is over everywhere. */
  onLogout: () => void;
}

let channel: BroadcastChannel | null = null;
const handlers = new Set<SessionHandlers>();

function getChannel(): BroadcastChannel | null {
  if (channel) return channel;
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<SessionMessage>) => onMessage(event.data);
  } catch {
    channel = null;
  }
  return channel;
}

function postMessage(message: SessionMessage): void {
  try {
    getChannel()?.postMessage(message);
  } catch {
    /* channel unavailable — degrade to a single-tab session */
  }
}

function onMessage(message: SessionMessage): void {
  switch (message.type) {
    case "token":
      // Adopt silently (no echo), then let subscribers react.
      storeToken(message.token, message.persist);
      handlers.forEach((h) => h.onToken(message.token));
      break;
    case "logout":
      clearToken();
      handlers.forEach((h) => h.onLogout());
      break;
    case "request":
      // A fresh tab is asking for the current session; answer only if we hold one.
      if (getToken()) postMessage({ type: "token", token: getToken()!, persist: isPersisted() });
      break;
  }
}

/**
 * Subscribe to session events coming from other tabs. Returns an unsubscribe function.
 * Creates the channel on first use, so tabs that never authenticate still don't open one.
 */
export function subscribeSession(handlersArg: SessionHandlers): () => void {
  handlers.add(handlersArg);
  getChannel();
  return () => {
    handlers.delete(handlersArg);
  };
}

/**
 * Ask the other tabs to share the current session. Called on boot by a tab that has no token of
 * its own, so opening the app in a new tab lands already-connected — even for a non-remembered
 * (per-tab) session that Web Storage alone would not share.
 */
export function requestSessionFromPeers(): void {
  postMessage({ type: "request" });
}

/**
 * Broadcast an explicit logout: every tab of this browser clears its session and returns to the
 * login screen. Deliberately distinct from {@link clearToken} (the silent, 401 path).
 */
export function broadcastLogout(): void {
  postMessage({ type: "logout" });
}
