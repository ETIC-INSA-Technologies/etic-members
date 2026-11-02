import type { ErreurApi } from "@etic-insa/auth";

function count(details: ErreurApi["details"], key: string): number {
  const value = details?.[key];
  return typeof value === "number" ? value : 0;
}

/** "1 membre est" / "3 membres sont" */
function agree(n: number, noun: string, verb: [string, string]): string {
  return `${n} ${noun}${n > 1 ? "s" : ""} ${n > 1 ? verb[1] : verb[0]}`;
}

/** Ce qui protège un groupe ou une permission : indispensable (`is_core`), critique (`is_system`). */
export interface Protectable {
  is_core?: boolean | null;
  is_system?: boolean | null;
}

/**
 * Pourquoi la suppression est refusée d'avance, ou rien. `nature` commence la phrase
 * (« Groupe », « Permission »). Le backend reste l'autorité.
 */
export function protectedDeleteLock(item: Protectable, nature: string): string | undefined {
  if (item.is_core) return `${nature} indispensable à l'application : suppression impossible`;
  if (item.is_system) return `${nature} critique : suppression bloquée`;
  return undefined;
}

export function groupDeleteLock(group: Protectable): string | undefined {
  return protectedDeleteLock(group, "Groupe");
}

/** Escalation shown when `DELETE /groups/{id}` reports members still attached. */
export function groupDeleteConflictMessage(conflict: ErreurApi, groupName: string): string {
  const members = count(conflict.details, "member_count");
  return (
    `${agree(members, "membre", ["est", "sont"])} encore rattaché${members > 1 ? "s" : ""} ` +
    `au groupe « ${groupName} ». Le supprimer les détachera automatiquement : ils perdront ` +
    `les permissions qu'ils tenaient de ce groupe. Cette action est journalisée et irréversible.`
  );
}

/** Escalation shown when `DELETE /permissions/{id}` reports the permission still in use. */
export function permissionDeleteConflictMessage(
  conflict: ErreurApi,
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
