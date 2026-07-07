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

export function useSchoolYears() {
  return useQuery({ queryKey: ["mandate-school-years"], queryFn: () => mandateApi.schoolYears() });
}

export function useMandatesByYear(schoolYear: string | null) {
  return useQuery({
    queryKey: ["mandates", schoolYear],
    queryFn: () => mandateApi.listMandates(schoolYear as string),
    enabled: !!schoolYear,
  });
}
