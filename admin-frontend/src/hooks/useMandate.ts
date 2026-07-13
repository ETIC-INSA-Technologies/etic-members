import { useQuery } from "@tanstack/react-query";
import { mandateApi } from "../api/mandate";

export function useCurrentPresident() {
  return useQuery({
    queryKey: ["current-president"],
    queryFn: () => mandateApi.currentPresident(),
    retry: false,
  });
}

export function useCurrentBoard() {
  return useQuery({ queryKey: ["current-board"], queryFn: () => mandateApi.currentBoard() });
}

export function useCurrentOfficers() {
  return useQuery({
    queryKey: ["current-officers"],
    queryFn: () => mandateApi.currentOfficers(),
  });
}

export function useMandateYears() {
  return useQuery({ queryKey: ["mandate-years"], queryFn: () => mandateApi.mandateYears() });
}

export function useMandatesByYear(mandateYear: string | null) {
  return useQuery({
    queryKey: ["mandates", mandateYear],
    queryFn: () => mandateApi.listMandates(mandateYear as string),
    enabled: !!mandateYear,
  });
}

export function useHandoverContext(enabled = true) {
  return useQuery({
    queryKey: ["handover-context"],
    queryFn: () => mandateApi.handoverContext(),
    enabled,
  });
}

export function useHandoverDraft(enabled = true) {
  return useQuery({
    queryKey: ["handover-draft"],
    queryFn: () => mandateApi.handoverDraft(),
    enabled,
    // The draft is working state: never serve a stale copy when (re)entering the page.
    staleTime: 0,
    gcTime: 0,
  });
}
