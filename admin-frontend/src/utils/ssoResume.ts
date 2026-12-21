import { API_BASE_URL } from "../config";

/**
 * Server-side SSO authorization endpoint (`GET /api/v1/auth/sso/authorize`).
 *
 * Satellites send the browser there — it is the only SSO entry point, the SPA has no page of
 * its own for it. The API reads the session from its own path-restricted cookie and answers
 * with a redirect. When the browser has no session, the API sends it to
 * `/login?resume=<that URL>`; after login the SPA navigates back
 * (`auth/ssoResumeNavigation.ts`, a `window.location.replace`).
 */
export const SERVER_AUTHORIZE_URL = `${API_BASE_URL}/auth/sso/authorize`;

/** Query parameter carrying the URL to navigate back to once the SPA holds a session. */
export const RESUME_PARAM = "resume";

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

/**
 * Marker the API adds to the resume URL once it has actually shown the profile-completion
 * prompt (`/profile?resume=…`), so that it does not hold the SSO a second time. Only the API
 * may set it: a resume carried anywhere else by the SPA must drop it.
 */
export const PROFILE_PROMPTED_PARAM = "_profile_prompted";

/**
 * Set by the API next to `resume` when it needs to know WHICH connected account goes to the
 * satellite: several are connected, or the satellite asked for a choice (« Changer de compte »).
 */
const CHOOSE_ACCOUNT_PARAM = "choose_account";

/** Whether the login page is to ask for an account instead of resuming with the current one. */
export function isAccountChoice(search: string = window.location.search): boolean {
  return new URLSearchParams(search).get(CHOOSE_ACCOUNT_PARAM) === "1" && !!readSsoResume(search);
}

/** The `/login` query of the account chooser for that SSO round-trip. */
export function accountChoiceSearch(resume: string): string {
  return `?${new URLSearchParams({ [RESUME_PARAM]: resume, [CHOOSE_ACCOUNT_PARAM]: "1" })}`;
}

const ACCOUNT_PARAM = "account";

/** `resume`, for the account `memberId`. The API only accepts an account the browser is actually
 * connected to: the parameter selects, it grants nothing. */
export function withSsoAccount(resume: string | null, memberId: string): string | null {
  if (!resume) return null;
  const url = new URL(resume);
  url.searchParams.set(ACCOUNT_PARAM, memberId);
  return url.toString();
}

/** The account a validated `resume` is for, if it names one. */
export function ssoAccountOf(resume: string | null): string | null {
  return resume ? new URL(resume).searchParams.get(ACCOUNT_PARAM) : null;
}

const ADD_ACCOUNT_PARAM = "add_account";

/** The `/login` query that connects one more account, next to the current one. */
export const ADD_ACCOUNT_SEARCH = `?${ADD_ACCOUNT_PARAM}=1`;

export function isAddingAccount(search: string = window.location.search): boolean {
  return new URLSearchParams(search).get(ADD_ACCOUNT_PARAM) === "1" && !readSsoResume(search);
}

/**
 * Query parameter carrying the SPA page to come back to after login (`/login?next=/members/12`):
 * a session that expired on that page, or a deep link opened without a session. Distinct from
 * `resume`, whose validation only ever lets the API's authorization endpoint through.
 */
export const NEXT_PARAM = "next";

/**
 * Turn a `next` candidate into an internal SPA path (`pathname + search + hash`), or null.
 *
 * Only a same-origin, root-relative path is accepted — never `//host`, `/\host`, an absolute URL
 * or a scheme — so the parameter cannot become an open redirect. The login pages themselves are
 * refused (they would loop), and so is `/`, which is where a login lands anyway.
 */
export function normalizeLoginNext(candidate: string | null | undefined): string | null {
  if (!candidate || !candidate.startsWith("/") || candidate.startsWith("//") || candidate.startsWith("/\\")) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(candidate, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  if (url.pathname === "/" || url.pathname === "/login" || url.pathname.startsWith("/auth/")) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The validated `next` path of the current page, or null. */
export function readLoginNext(search: string = window.location.search): string | null {
  return normalizeLoginNext(new URLSearchParams(search).get(NEXT_PARAM));
}

/**
 * La query de `/login` : la reprise SSO si elle est là, sinon la page à rouvrir, sinon rien.
 *
 * Un seul endroit décide de cet arbitrage — une reprise satellite attend son code, la page
 * interne peut toujours être rouverte après. `resume` est supposé déjà validé, `next` est validé
 * ici (chemin interne seulement).
 */
export function loginSearch(resume: string | null, next?: string | null): string {
  if (resume) return `?${new URLSearchParams({ [RESUME_PARAM]: resume })}`;
  const path = normalizeLoginNext(next);
  return path ? `?${new URLSearchParams({ [NEXT_PARAM]: path })}` : "";
}

/** The `/login` query that brings the user back to `path` once connected (empty if not allowed). */
export function loginSearchForNext(path: string | null | undefined): string {
  return loginSearch(null, path);
}

/**
 * The `/login` query of a protected page's own `resume`, normalized and stripped of
 * `_profile_prompted`: the login that follows starts a new round-trip, and the API must be free to
 * hold it on the profile prompt again. Empty when the page carries no valid resume — the caller
 * then decides what else may travel (cf. `ProtectedRoute`).
 */
export function loginSearchForProtectedPage(search: string): string {
  const resume = readSsoResume(search);
  if (!resume) return "";
  const url = new URL(resume);
  // Guarded: `delete` re-serializes the whole query even when the marker is absent.
  if (url.searchParams.has(PROFILE_PROMPTED_PARAM)) url.searchParams.delete(PROFILE_PROMPTED_PARAM);
  return loginSearch(url.toString());
}

/** The normalized `resume` URL of the current page, or null. */
export function readSsoResume(search: string = window.location.search): string | null {
  return normalizeSsoResume(new URLSearchParams(search).get(RESUME_PARAM));
}
