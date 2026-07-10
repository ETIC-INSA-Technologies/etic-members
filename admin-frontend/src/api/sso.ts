import { api } from "./client";
import type { SsoAuthorizeRequest, SsoAuthorizeResponse } from "../types/api";

export const ssoApi = {
  /** Mint a one-time SSO code towards a satellite app (session required). */
  authorize: (payload: SsoAuthorizeRequest) =>
    api.post<SsoAuthorizeResponse>("/auth/sso/authorize", payload),
};
