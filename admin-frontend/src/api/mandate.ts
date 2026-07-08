import { api } from "./client";
import type {
  CurrentBoardResponse,
  CurrentOfficersResponse,
  CurrentPresidentResponse,
  MandateCreateRequest,
  MandateListItem,
  MandateListResponse,
  MandateUpdateRequest,
  MandateYearsResponse,
} from "../types/api";

export const mandateApi = {
  currentPresident: () => api.get<CurrentPresidentResponse>("/mandate/current-president"),
  currentBoard: () => api.get<CurrentBoardResponse>("/mandate/current-board"),
  currentOfficers: () => api.get<CurrentOfficersResponse>("/mandate/current-officers"),
  mandateYears: () => api.get<MandateYearsResponse>("/mandate/mandate-years"),
  listMandates: (mandateYear: string) =>
    api.get<MandateListResponse>(
      `/mandate/mandates?mandate_year=${encodeURIComponent(mandateYear)}`,
    ),
  createMandate: (payload: MandateCreateRequest) =>
    api.post<MandateListItem>("/mandate/mandates", payload),
  updateMandate: (id: string, payload: MandateUpdateRequest) =>
    api.patch<MandateListItem>(`/mandate/mandates/${id}`, payload),
  deleteMandate: (id: string) => api.delete<void>(`/mandate/mandates/${id}`),
};
