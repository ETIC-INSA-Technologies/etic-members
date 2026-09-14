import { api } from "./client";

export const ssoApi = {
  /**
   * (Re)establish the SSO cookie from the Bearer session this SPA holds. Sent with
   * credentials so the browser stores the `Set-Cookie` of a cross-origin API response. The
   * login exchange sets the same cookie; this covers sessions that predate it, mock-mode
   * sessions and cleared cookies.
   */
  establishSession: () => api.post<void>("/auth/sso/session", undefined, { credentials: "include" }),
};
