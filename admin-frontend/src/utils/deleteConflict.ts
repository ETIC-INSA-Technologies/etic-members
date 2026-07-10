import type { ApiError } from "../api/client";

function count(details: ApiError["details"], key: string): number {
  const value = details?.[key];
  return typeof value === "number" ? value : 0;
}

/** "1 membre est" / "3 membres sont" */
function agree(n: number, noun: string, verb: [string, string]): string {
  return `${n} ${noun}${n > 1 ? "s" : ""} ${n > 1 ? verb[1] : verb[0]}`;
}

/** Escalation shown when `DELETE /groups/{id}` reports members still attached. */
export function groupDeleteConflictMessage(conflict: ApiError, groupName: string): string {
  const members = count(conflict.details, "member_count");
  return (
    `${agree(members, "membre", ["est", "sont"])} encore rattaché${members > 1 ? "s" : ""} ` +
    `au groupe « ${groupName} ». Le supprimer les détachera automatiquement : ils perdront ` +
    `les permissions qu'ils tenaient de ce groupe. Cette action est journalisée et irréversible.`
  );
}

/** Escalation shown when `DELETE /permissions/{id}` reports the permission still in use. */
export function permissionDeleteConflictMessage(
  conflict: ApiError,
  permissionCode: string,
): string {
  const groups = count(conflict.details, "group_usage");
  const apps = count(conflict.details, "application_usage");
  const users = [
    groups > 0 ? agree(groups, "groupe", ["utilise", "utilisent"]) : null,
    apps > 0 ? agree(apps, "application", ["utilise", "utilisent"]) : null,
  ].filter(Boolean);
  return (
    `${users.join(" et ")} encore la permission « ${permissionCode} ». La supprimer la ` +
    `retirera automatiquement partout : les membres concernés perdront le droit correspondant. ` +
    `Cette action est journalisée et irréversible.`
  );
}
