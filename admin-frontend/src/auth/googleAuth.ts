import { api } from "../api/client";
import { GOOGLE_CLIENT_ID } from "../config";
import { generateCodeChallenge, generateCodeVerifier, generateState } from "./pkce";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";

const VERIFIER_KEY = "etic_admin_pkce_verifier";
const STATE_KEY = "etic_admin_pkce_state";
// The "Rester connecté" choice is made on /login but only used on /auth/callback,
// with a full redirect to Google in between — so it has to outlive the page.
const REMEMBER_KEY = "etic_admin_remember_me";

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
 * decides the resulting session's lifetime (1 hour, or 30 days when ticked).
 */
export async function startGoogleLogin(rememberMe = false): Promise<void> {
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

  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: getRedirectUri(),
    response_type: "code",
    scope: "openid email profile",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    prompt: "select_account",
  });

  window.location.assign(`${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`);
}

export interface CompletedLogin {
  /** ETIC session token to send to the API as `Authorization: Bearer <token>`. */
  token: string;
  /** Whether the user asked to stay connected — decides where the token is stored. */
  rememberMe: boolean;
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
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(REMEMBER_KEY);

  if (!expectedState || state !== expectedState) {
    throw new Error("État OAuth invalide (protection CSRF). Réessayez la connexion.");
  }
  if (!verifier) {
    throw new Error("Vérificateur PKCE introuvable. Réessayez la connexion.");
  }

  const { access_token } = await api.post<{ access_token: string; expires_in: number }>(
    "/auth/google/token",
    {
      code,
      code_verifier: verifier,
      redirect_uri: getRedirectUri(),
      remember_me: rememberMe,
    },
  );
  return { token: access_token, rememberMe };
}
