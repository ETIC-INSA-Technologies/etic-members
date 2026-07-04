import { api } from "./client";
import type { MeResponse, MeGroupsResponse, MePermissionsResponse } from "../types/api";

export const meApi = {
  get: () => api.get<MeResponse>("/me"),
  groups: () => api.get<MeGroupsResponse>("/me/groups"),
  permissions: () => api.get<MePermissionsResponse>("/me/permissions"),
};
