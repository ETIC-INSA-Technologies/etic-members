import { API_BASE_URL } from "../config";

/**
 * Server-side SSO authorization endpoint (`GET /api/v1/auth/sso/authorize`).
 *
 * Satellites send the browser there; the API reads the session from its own path-restricted
 * cookie and answers with a redirect. When the browser has no session, the API sends it to
 * `/login?resume=<that URL>`; after login the SPA navigates back (`window.location.assign`).
 */
export const SERVER_AUTHORIZE_URL = `${API_BASE_URL}/auth/sso/authorize`;

/** Query parameter carrying the URL to navigate back to once the SPA holds a session. */
export const RESUME_PARAM = "resume";

/** The legacy `/authorize` SPA page forwards to the server endpoint with the same parameters. */
export function buildServerAuthorizeUrl(params: {
  app: string;
  redirect_uri: string;
  state?: string | null;
}): string {
  const query = new URLSearchParams({ app: params.app, redirect_uri: params.redirect_uri });
  if (params.state) query.set("state", params.state);
  return `${SERVER_AUTHORIZE_URL}?${query.toString()}`;
}

/**
 * Accept a `resume` URL **only** if it points at the API's own authorization endpoint:
 * strict comparison of origin and path against `VITE_API_BASE_URL`. Anything else — another
 * host, another path, a relative URL, a `javascript:` scheme — is ignored, so the parameter
 * can never become an open redirect.
 */
export function isSsoResumeUrl(candidate: string | null | undefined): candidate is string {
  if (!candidate) return false;
  let expected: URL;
  let url: URL;
  try {
    expected = new URL(SERVER_AUTHORIZE_URL, window.location.origin);
    url = new URL(candidate);
  } catch {
    return false;
  }
  return url.origin === expected.origin && url.pathname === expected.pathname;
}

/** The validated `resume` URL of the current page, or null. */
export function readSsoResume(search: string = window.location.search): string | null {
  const value = new URLSearchParams(search).get(RESUME_PARAM);
  return isSsoResumeUrl(value) ? value : null;
}
