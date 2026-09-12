import { API_BASE_URL } from "../config";
import { getToken, clearToken } from "../auth/tokenStorage";
import type { ErrorEnvelope } from "../types/api";

/**
 * Thrown for every non-2xx response. Carries the parsed error envelope
 * (ARCHITECTURE.md §8) so callers/UI can show `message` + `details` and
 * branch on `code` (e.g. "forbidden", "not_found", "conflict").
 */
export class ApiError extends Error {
  code: string;
  status: number;
  details: Record<string, unknown> | null;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> | null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details ?? null;
  }
}

/** Fired when the API returns 401 so the app can force a re-login. */
export const AUTH_EVENT = "etic-admin:unauthorized";

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** Pass a FormData body as-is (skips JSON.stringify + content-type header). */
  formData?: FormData;
  signal?: AbortSignal;
  /**
   * Cookie policy of the fetch. The API is Bearer-only and the default (`same-origin`) sends
   * no cookie to it. `include` is reserved for the three calls that set or clear the SSO
   * cookie (login, logout, `/auth/sso/session`): without it the browser would drop the
   * `Set-Cookie` of a cross-origin response.
   */
  credentials?: RequestCredentials;
}

function buildUrl(path: string, query?: RequestOptions["query"]): string {
  const url = new URL(`${API_BASE_URL}${path}`, window.location.origin);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === "") continue;
      url.searchParams.set(key, String(value));
    }
  }
  // Use pathname+search only if API_BASE_URL is same-origin-relative; otherwise
  // URL() above already resolved against API_BASE_URL correctly since it's absolute.
  return url.toString();
}

async function parseErrorEnvelope(response: Response): Promise<ErrorEnvelope["error"]> {
  try {
    const data = (await response.json()) as Partial<ErrorEnvelope>;
    if (data?.error?.message) {
      return {
        code: data.error.code ?? "unknown_error",
        message: data.error.message,
        details: data.error.details ?? null,
      };
    }
  } catch {
    // response wasn't JSON — fall through to generic message
  }
  return {
    code: `http_${response.status}`,
    message: `Erreur inattendue (HTTP ${response.status}).`,
    details: null,
  };
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, query, formData, signal, credentials } = options;
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  let requestBody: BodyInit | undefined;
  if (formData) {
    requestBody = formData;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestBody = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: requestBody,
      signal,
      credentials,
    });
  } catch {
    throw new ApiError(0, "network_error", "Impossible de contacter l'API. Vérifiez votre connexion.", null);
  }

  if (response.status === 401) {
    clearToken();
    window.dispatchEvent(new CustomEvent(AUTH_EVENT));
  }

  if (!response.ok) {
    const error = await parseErrorEnvelope(response);
    throw new ApiError(response.status, error.code, error.message, error.details ?? null);
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

/**
 * Fetch a binary resource (image, PDF…) with the same Bearer auth as {@link apiRequest}.
 * Needed because a plain `<img src>` / `<a href>` can't carry the Authorization header,
 * so authenticated media must be fetched here and shown via an object URL.
 */
export async function apiFetchBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(buildUrl(path), { method: "GET", headers, signal });
  } catch {
    throw new ApiError(0, "network_error", "Impossible de contacter l'API. Vérifiez votre connexion.", null);
  }

  if (response.status === 401) {
    clearToken();
    window.dispatchEvent(new CustomEvent(AUTH_EVENT));
  }
  if (!response.ok) {
    const error = await parseErrorEnvelope(response);
    throw new ApiError(response.status, error.code, error.message, error.details ?? null);
  }
  return response.blob();
}

export const api = {
  get: <T>(path: string, query?: RequestOptions["query"], signal?: AbortSignal) =>
    apiRequest<T>(path, { method: "GET", query, signal }),
  getBlob: (path: string, signal?: AbortSignal) => apiFetchBlob(path, signal),
  post: <T>(path: string, body?: unknown, options?: Pick<RequestOptions, "credentials">) =>
    apiRequest<T>(path, { method: "POST", body, ...options }),
  put: <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: "PUT", body }),
  patch: <T>(path: string, body?: unknown) => apiRequest<T>(path, { method: "PATCH", body }),
  // DELETE carries no body in this API; its options travel as query params
  // (e.g. `?confirm=true` on the endpoints that guard a cascading delete).
  delete: <T>(path: string, query?: RequestOptions["query"]) =>
    apiRequest<T>(path, { method: "DELETE", query }),
  postForm: <T>(path: string, formData: FormData) => apiRequest<T>(path, { method: "POST", formData }),
};
