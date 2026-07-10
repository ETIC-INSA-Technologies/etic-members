import type { MeResponse } from "../types/api";

/**
 * Where "my own record" lives for the connected user.
 *
 * Two pages describe the same member. `/members/:id` is the admin surface: it needs
 * `members.read` and exposes the mandates, the groups and the edit actions. `/profile` is the
 * fallback every authenticated member can open, backed by `/me` rather than the admin
 * endpoint. Send people to the richer page whenever they are allowed to see it.
 *
 * Returns `null` for a session with no member record attached — there is nothing to link to.
 */
export function ownMemberPath(
  me: MeResponse | null | undefined,
  hasPermission: (code: string) => boolean,
): string | null {
  if (!me?.member_id) return null;
  return hasPermission("eticmembers.members.read") ? `/members/${me.member_id}` : "/profile";
}
