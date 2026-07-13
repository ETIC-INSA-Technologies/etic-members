import { api } from "./client";
import type {
  OkResponse,
  Position,
  PositionCreateRequest,
  PositionUpdateRequest,
  PositionsListResponse,
} from "../types/api";

export const positionsApi = {
  list: () => api.get<PositionsListResponse>("/positions"),
  create: (payload: PositionCreateRequest) => api.post<Position>("/positions", payload),
  update: (code: string, payload: PositionUpdateRequest) =>
    api.patch<Position>(`/positions/${encodeURIComponent(code)}`, payload),
  remove: (code: string) => api.delete<OkResponse>(`/positions/${encodeURIComponent(code)}`),
};
