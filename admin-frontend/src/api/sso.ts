import { api, apiAs } from "./client";
import type { SsoAccount } from "../types/api";

export const ssoApi = {
  /**
   * (Re)establish the SSO cookie from the Bearer session this SPA holds. Sent with
   * credentials so the browser stores the `Set-Cookie` of a cross-origin API response. The
   * login exchange sets the same cookie; this covers sessions that predate it, mock-mode
   * sessions and cleared cookies.
   */
  establishSession: () => api.post<void>("/auth/sso/session", undefined, { credentials: "include" }),
  /** Same, for an account that is not the active one. */
  establishSessionAs: (token: string) =>
    apiAs(token).post<void>("/auth/sso/session", undefined, { credentials: "include" }),
  /** The accounts this browser is connected to, read from the SSO cookies by the API. */
  accounts: () => api.get<SsoAccount[]>("/auth/sso/accounts", { credentials: "include" }),
};
