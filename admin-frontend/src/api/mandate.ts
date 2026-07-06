import { api } from "./client";
import type { CurrentBoardResponse, CurrentPresidentResponse, MandateCreateRequest } from "../types/api";

export const mandateApi = {
  currentPresident: () => api.get<CurrentPresidentResponse>("/mandate/current-president"),
  currentBoard: () => api.get<CurrentBoardResponse>("/mandate/current-board"),
  createMandate: (payload: MandateCreateRequest) =>
    api.post<unknown>("/mandate/mandates", payload),
};
