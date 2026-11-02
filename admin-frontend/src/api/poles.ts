import { api, chemin } from "./client";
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
    api.patch<Pole>(chemin`/poles/${code}`, payload),
  remove: (code: string) => api.delete<OkResponse>(chemin`/poles/${code}`),
};
