import { api } from "./client";
import type { CurrentBoardResponse, CurrentPresidentResponse, MandateCreateRequest } from "../types/api";

export const associationApi = {
  currentPresident: () => api.get<CurrentPresidentResponse>("/association/current-president"),
  currentBoard: () => api.get<CurrentBoardResponse>("/association/current-board"),
  createMandate: (payload: MandateCreateRequest) =>
    api.post<unknown>("/association/mandates", payload),
};
