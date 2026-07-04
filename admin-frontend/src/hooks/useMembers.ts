import { useQuery } from "@tanstack/react-query";
import { membersApi } from "../api/members";
import type { MembersListParams } from "../types/api";

export function useMembers(params: MembersListParams) {
  return useQuery({
    queryKey: ["members", params],
    queryFn: ({ signal }) => membersApi.list(params, signal),
    placeholderData: (prev) => prev,
  });
}

export function useMember(id: string | undefined) {
  return useQuery({
    queryKey: ["member", id],
    queryFn: () => membersApi.get(id as string),
    enabled: !!id,
  });
}
