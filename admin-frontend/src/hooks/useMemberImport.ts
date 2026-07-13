import { useQuery } from "@tanstack/react-query";
import { membersApi } from "../api/members";

/** The importable fields and their rules: the spec the CSV mapping and the table validate against. */
export function useMemberImportSchema() {
  return useQuery({
    queryKey: ["member-import-schema"],
    queryFn: () => membersApi.importSchema(),
    // Static for the lifetime of a deployment.
    staleTime: Infinity,
  });
}

/** The single shared import draft, so any admin can resume the import from any browser. */
export function useMemberImportDraft() {
  return useQuery({
    queryKey: ["member-import-draft"],
    queryFn: () => membersApi.importDraft(),
    // The draft is working state: never serve a stale copy when (re)entering the page.
    staleTime: 0,
    gcTime: 0,
  });
}
