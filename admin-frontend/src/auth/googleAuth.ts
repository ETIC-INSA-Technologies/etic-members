import { api } from "../api/client";
import { GOOGLE_CLIENT_ID } from "../config";
import { generateCodeChallenge, generateCodeVerifier, generateState } from "./pkce";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";

const VERIFIER_KEY = "etic_admin_pkce_verifier";
const STATE_KEY = "etic_admin_pkce_state";

export function getRedirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

/**
 * Starts the Authorization Code + PKCE flow: builds the Google consent URL
 * and redirects the browser to it. The code→token exchange is completed
 * server-side (see completeGoogleLogin), since Google requires the confidential
 * client_secret at its token endpoint even with PKCE.
 */
export async function startGoogleLogin(): Promise<void> {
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

/**
 * Completes the flow on the /auth/callback route: validates `state`, then asks
 * the backend to exchange the authorization `code` (+ PKCE verifier) for tokens.
 * The exchange runs server-side because Google requires the confidential
 * client_secret at its token endpoint. Returns the Google ID token to send to
 * the API as `Authorization: Bearer <id_token>`.
 */
export async function completeGoogleLogin(code: string, state: string): Promise<string> {
  const expectedState = sessionStorage.getItem(STATE_KEY);
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);

  if (!expectedState || state !== expectedState) {
    throw new Error("État OAuth invalide (protection CSRF). Réessayez la connexion.");
  }
  if (!verifier) {
    throw new Error("Vérificateur PKCE introuvable. Réessayez la connexion.");
  }

  const { id_token } = await api.post<{ id_token: string }>("/auth/google/token", {
    code,
    code_verifier: verifier,
    redirect_uri: getRedirectUri(),
  });
  return id_token;
}
