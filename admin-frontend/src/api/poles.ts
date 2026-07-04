import { api } from "./client";
import type { Pole, PoleCreateRequest, PolesListResponse } from "../types/api";

export const polesApi = {
  list: () => api.get<PolesListResponse>("/poles"),
  create: (payload: PoleCreateRequest) => api.post<Pole>("/poles", payload),
  remove: (id: string) => api.delete<void>(`/poles/${id}`),
};
