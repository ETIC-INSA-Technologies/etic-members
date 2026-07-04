import { api } from "./client";
import type { AuthzCheckRequest, AuthzCheckResponse } from "../types/api";

export const authzApi = {
  check: (permission: string) =>
    api.post<AuthzCheckResponse>("/authz/check", { permission } satisfies AuthzCheckRequest),
};
