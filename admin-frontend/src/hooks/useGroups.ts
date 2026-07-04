import { useQuery } from "@tanstack/react-query";
import { groupsApi } from "../api/groups";

export function useGroups() {
  return useQuery({ queryKey: ["groups"], queryFn: () => groupsApi.list() });
}

/**
 * No `GET /groups/{id}` is documented in the cahier (§13 only lists
 * GET /groups, POST, PATCH, DELETE). The admin UI derives a single group's
 * detail from the already-fetched list rather than adding an unspecified
 * endpoint call.
 */
export function useGroup(id: string | undefined) {
  const list = useGroups();
  const group = list.data?.items.find((g) => g.id === id);
  return { ...list, data: group };
}

export function useGroupMembers(code: string | undefined) {
  return useQuery({
    queryKey: ["group-members", code],
    queryFn: () => groupsApi.members(code as string),
    enabled: !!code,
  });
}

export function useGroupPermissions(groupId: string | undefined) {
  return useQuery({
    queryKey: ["group-permissions", groupId],
    queryFn: () => groupsApi.permissions(groupId as string),
    enabled: !!groupId,
    retry: false,
  });
}
