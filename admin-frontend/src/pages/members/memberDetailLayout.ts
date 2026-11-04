import { useAuth } from "../../auth/AuthContext";

// Mise en page et droits de la fiche d'un membre, communs à la page et à son squelette de
// chargement (`MemberDetailSkeleton`) : une seule source, pour que le squelette ne s'en écarte
// pas.

/** Deux colonnes sur grand écran : l'identité (20rem) à gauche, le reste à droite. */
export const GRILLE_FICHE = "grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]";

/** Groupes d'informations d'une même carte, séparés par des filets. */
export const SECTIONS_SEPAREES =
  "flex flex-col divide-y [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0";

/** Les droits qui font apparaître les boutons de la fiche : gérer le membre (en-tête, photo,
 *  bulletin), ses mandats, ses groupes. */
export function useMemberDetailRights() {
  const { hasPermission } = useAuth();
  return {
    canManage: hasPermission("eticmembers.members.manage"),
    canManageOrg: hasPermission("eticmembers.org.manage"),
    canManageAccess: hasPermission("eticmembers.access.manage"),
  };
}
