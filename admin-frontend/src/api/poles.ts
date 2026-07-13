import { api } from "./client";
import type {
  OkResponse,
  Pole,
  PoleCreateRequest,
  PoleUpdateRequest,
  PolesListResponse,
} from "../types/api";

export const polesApi = {
  list: () => api.get<PolesListResponse>("/poles"),
  create: (payload: PoleCreateRequest) => api.post<Pole>("/poles", payload),
  update: (code: string, payload: PoleUpdateRequest) =>
    api.patch<Pole>(`/poles/${encodeURIComponent(code)}`, payload),
  remove: (code: string) => api.delete<OkResponse>(`/poles/${encodeURIComponent(code)}`),
};
