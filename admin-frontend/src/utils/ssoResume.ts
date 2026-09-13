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
 * Turn a `resume` candidate into the URL to navigate to, or null if it is not a resume URL.
 *
 * The **path** must be exactly the authorization endpoint's; the **origin** of the
 * candidate is deliberately ignored and replaced by the one of `VITE_API_BASE_URL`. The API
 * builds `resume` from how it sees itself, which behind a reverse proxy is not its public
 * URL (production answered `http://auth…` when browsers reach `https://auth…`): a strict
 * origin check silently dropped the resume, and a satellite login ended on ETIC Members.
 * Only the query string is taken from the candidate, so the navigation target is always
 * this API's own endpoint — which re-validates `app` and `redirect_uri` itself — and the
 * parameter can never become an open redirect (another host, another path, a
 * `javascript:` scheme all yield null).
 */
export function normalizeSsoResume(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  let expected: URL;
  let url: URL;
  try {
    expected = new URL(SERVER_AUTHORIZE_URL, window.location.origin);
    url = new URL(candidate, expected);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.pathname !== expected.pathname) return null;
  return `${expected.origin}${expected.pathname}${url.search}`;
}

/** The normalized `resume` URL of the current page, or null. */
export function readSsoResume(search: string = window.location.search): string | null {
  return normalizeSsoResume(new URLSearchParams(search).get(RESUME_PARAM));
}
