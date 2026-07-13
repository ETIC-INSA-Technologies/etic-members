import { api } from "./client";
import type {
  CurrentBoardResponse,
  CurrentOfficersResponse,
  CurrentPresidentResponse,
  HandoverCommitResponse,
  HandoverContextResponse,
  HandoverDraftPayload,
  HandoverDraftResponse,
  HandoverPlanRequest,
  HandoverPreviewResponse,
  MandateCreateRequest,
  MandateListResponse,
  MandateOut,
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
  // Création/édition rendent `MandateOut` : la ligne brute (ids + pôle + année), pas la
  // ligne dénormalisée de la liste (`MandateListItem`, avec nom, e-mail, libellé du poste).
  // L'UI recharge la liste après coup, elle ne lit pas ce corps.
  createMandate: (payload: MandateCreateRequest) =>
    api.post<MandateOut>("/mandate/mandates", payload),
  updateMandate: (id: string, payload: MandateUpdateRequest) =>
    api.patch<MandateOut>(`/mandate/mandates/${id}`, payload),
  deleteMandate: (id: string) => api.delete<void>(`/mandate/mandates/${id}`),

  // Annual handover utility (« passation »).
  handoverContext: () => api.get<HandoverContextResponse>("/mandate/handover/context"),
  handoverDraft: () => api.get<HandoverDraftResponse>("/mandate/handover/draft"),
  /** `version` = celle lue au chargement (verrou optimiste) ; la réponse porte la nouvelle. */
  saveHandoverDraft: (targetYear: string, payload: HandoverDraftPayload, version: number) =>
    api.put<HandoverDraftResponse>("/mandate/handover/draft", {
      target_year: targetYear,
      payload,
      version,
    }),
  deleteHandoverDraft: () => api.delete<void>("/mandate/handover/draft"),
  previewHandover: (plan: HandoverPlanRequest) =>
    api.post<HandoverPreviewResponse>("/mandate/handover/preview", plan),
  commitHandover: (plan: HandoverPlanRequest) =>
    api.post<HandoverCommitResponse>("/mandate/handover/commit", plan),
};
