import { api } from "./client";
import type {
  MeResponse,
  MeGroupsResponse,
  MePermissionsResponse,
  MeUpdateRequest,
} from "../types/api";

export const meApi = {
  get: () => api.get<MeResponse>("/me"),
  groups: () => api.get<MeGroupsResponse>("/me/groups"),
  permissions: () => api.get<MePermissionsResponse>("/me/permissions"),
  /** Edit one's own profile. Only the self-editable fields are accepted (see MeUpdateRequest). */
  update: (body: MeUpdateRequest) => api.patch<MeResponse>("/me", body),
};
