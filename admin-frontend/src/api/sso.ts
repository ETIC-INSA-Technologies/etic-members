import { api } from "./client";
import type { SsoAuthorizeRequest, SsoAuthorizeResponse } from "../types/api";

export const ssoApi = {
  /** TRANSITION — mint a one-time SSO code towards a satellite app (session required).
   * Superseded by the server-side `GET /auth/sso/authorize`; removed with the legacy page. */
  authorize: (payload: SsoAuthorizeRequest) =>
    api.post<SsoAuthorizeResponse>("/auth/sso/authorize", payload),
  /**
   * (Re)establish the SSO cookie from the Bearer session this SPA holds. Sent with
   * credentials so the browser stores the `Set-Cookie` of a cross-origin API response. The
   * login exchange sets the same cookie; this covers sessions that predate it, mock-mode
   * sessions and cleared cookies.
   */
  establishSession: () => api.post<void>("/auth/sso/session", undefined, { credentials: "include" }),
};
