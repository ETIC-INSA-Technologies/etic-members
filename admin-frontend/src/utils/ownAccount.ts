/**
 * Pourquoi l'action est refusée sur son propre compte, ou rien : nul ne se supprime ni ne se
 * désactive depuis la fiche, la modification ou un lot. Se désactiver reste permis par la
 * passation (statut programmé) et l'import CSV. Mêmes phrases que le 409 du serveur
 * (`self_delete`, `self_disable`), qui reste l'autorité.
 */
export function selfLock(action: "delete" | "disable", isOwnAccount: boolean): string | undefined {
  if (!isOwnAccount) return undefined;
  return action === "delete"
    ? "Vous ne pouvez pas supprimer votre propre compte."
    : "Vous ne pouvez pas désactiver votre propre compte.";
}
