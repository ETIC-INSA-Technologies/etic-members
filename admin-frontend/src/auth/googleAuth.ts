import { GOOGLE_CLIENT_ID } from "../config";
import { generateCodeChallenge, generateCodeVerifier, generateState } from "./pkce";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

const VERIFIER_KEY = "etic_admin_pkce_verifier";
const STATE_KEY = "etic_admin_pkce_state";

export function getRedirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

/**
 * Starts the Authorization Code + PKCE flow: builds the Google consent URL
 * and redirects the browser to it. No client secret is used (public client),
 * relying on Google's PKCE support for the code exchange (see README's
 * "Google login" section for the exact OAuth client configuration required).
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

interface TokenResponse {
  id_token?: string;
  access_token?: string;
  error?: string;
  error_description?: string;
}

/**
 * Completes the flow on the /auth/callback route: validates `state`,
 * exchanges the authorization `code` for tokens directly from the browser
 * (PKCE, no client secret), and returns the Google ID token to send to the
 * API as `Authorization: Bearer <id_token>`.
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

  const body = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: getRedirectUri(),
  });

  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json()) as TokenResponse;

  if (!response.ok || !data.id_token) {
    throw new Error(
      data.error_description ||
        "Échec de l'échange du code d'autorisation. Le client OAuth Google doit être configuré pour PKCE sans secret (type Application Web avec 'client public') ou l'échange doit être proxifié par le backend.",
    );
  }
  return data.id_token;
}
