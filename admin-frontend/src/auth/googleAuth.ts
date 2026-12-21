import { api } from "../api/client";
import { GOOGLE_CLIENT_ID } from "../config";
import type { SessionTokenResponse } from "../types/api";
import { generateCodeChallenge, generateCodeVerifier, generateState } from "./pkce";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";

const VERIFIER_KEY = "etic_admin_pkce_verifier";
const STATE_KEY = "etic_admin_pkce_state";
// The "Rester connecté" choice is made on /login but only used on /auth/callback,
// with a full redirect to Google in between — so it has to outlive the page.
const REMEMBER_KEY = "etic_admin_remember_me";
// Same round trip for the SSO `resume` URL a satellite login arrived with: the API sent the
// browser to `/login?resume=…`, Google sends it back to `/auth/callback` without our query.
// Unlike the PKCE material it survives a failed exchange (see `clearLoginReturn`): the callback
// page needs it to send the user back to `/login?resume=…` rather than to a plain login.
const RESUME_KEY = "etic_admin_login_resume";
// And for the SPA page to come back to (`/login?next=…`, e.g. after a session expired on it).
const NEXT_KEY = "etic_admin_login_next";

export function getRedirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

/**
 * Starts the Authorization Code + PKCE flow: builds the Google consent URL
 * and redirects the browser to it. The code→token exchange is completed
 * server-side (see completeGoogleLogin), since Google requires the confidential
 * client_secret at its token endpoint even with PKCE.
 *
 * `rememberMe` is carried across the redirect and replayed to the backend, which
 * decides the resulting session's lifetime (2 hours, or 30 days when ticked).
 *
 * `email` reconnects a known account: Google goes straight to it. Only a hint — the account that
 * comes back is whichever the user signed in with. `replace` drops the current page from the
 * history, for a page that leaves by itself: coming back to it would only leave again.
 */
export async function startGoogleLogin(
  rememberMe = false,
  resume: string | null = null,
  next: string | null = null,
  { email, replace = false }: { email?: string; replace?: boolean } = {},
): Promise<void> {
  if (!GOOGLE_CLIENT_ID) {
    throw new Error(
      "VITE_GOOGLE_CLIENT_ID n'est pas configuré. Utilisez la connexion de développement (mock) ou configurez un client OAuth Google.",
    );
  }
  const verifier = generateCodeVerifier();
  const challenge = await generateCodeChallenge(verifier);
  const state = generateState();
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);
  sessionStorage.setItem(REMEMBER_KEY, rememberMe ? "1" : "0");
  if (resume) sessionStorage.setItem(RESUME_KEY, resume);
  else sessionStorage.removeItem(RESUME_KEY);
  if (next) sessionStorage.setItem(NEXT_KEY, next);
  else sessionStorage.removeItem(NEXT_KEY);

  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: getRedirectUri(),
    response_type: "code",
    scope: "openid email profile",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    // L'un ou l'autre : `select_account` ferait choisir malgré le compte indiqué.
    ...(email ? { login_hint: email } : { prompt: "select_account" }),
  });

  const url = `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  if (replace) window.location.replace(url);
  else window.location.assign(url);
}

export interface CompletedLogin {
  /** ETIC session token to send to the API as `Authorization: Bearer <token>`. */
  token: string;
  /** Whether the user asked to stay connected — decides where the token is stored. */
  rememberMe: boolean;
  /** SSO authorization URL to navigate back to (already validated by the login page), if any. */
  resume: string | null;
  /** SPA page to come back to (raw, to be re-validated), if any. */
  next: string | null;
}

/** The SSO `resume` URL the current login started with, if any — raw, to be re-validated. */
export function peekLoginResume(): string | null {
  return sessionStorage.getItem(RESUME_KEY);
}

/** The SPA page the current login started from, if any — raw, to be re-validated. */
export function peekLoginNext(): string | null {
  return sessionStorage.getItem(NEXT_KEY);
}

/** Forget where the login was headed (`resume` and `next`) once it has succeeded — or been given up on. */
export function clearLoginReturn(): void {
  sessionStorage.removeItem(RESUME_KEY);
  sessionStorage.removeItem(NEXT_KEY);
}

/**
 * Completes the flow on the /auth/callback route: validates `state`, then asks
 * the backend to exchange the authorization `code` (+ PKCE verifier) for a session.
 * The exchange runs server-side because Google requires the confidential
 * client_secret at its token endpoint; the backend verifies Google's ID token there
 * and returns a session token of its own, never Google's.
 */
export async function completeGoogleLogin(code: string, state: string): Promise<CompletedLogin> {
  const expectedState = sessionStorage.getItem(STATE_KEY);
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  const rememberMe = sessionStorage.getItem(REMEMBER_KEY) === "1";
  const resume = peekLoginResume();
  const next = peekLoginNext();
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(REMEMBER_KEY);

  if (!expectedState || state !== expectedState) {
    throw new Error("État OAuth invalide (protection CSRF). Réessayez la connexion.");
  }
  if (!verifier) {
    throw new Error("Vérificateur PKCE introuvable. Réessayez la connexion.");
  }

  // `credentials: "include"`: the response also sets the SSO cookie (server-side
  // `/auth/sso/authorize` reads it), which a cross-origin fetch only stores when asked to.
  const { access_token } = await api.post<SessionTokenResponse>(
    "/auth/google/token",
    {
      code,
      code_verifier: verifier,
      redirect_uri: getRedirectUri(),
      remember_me: rememberMe,
    },
    { credentials: "include" },
  );
  return { token: access_token, rememberMe, resume, next };
}
