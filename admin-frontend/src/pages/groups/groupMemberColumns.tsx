import {
  DataTableCellLink,
  DataTableColumnHeader,
  createDataTableColumnHelper,
} from "@etic-insa/ui";
import { MemberStatusBadge } from "../../components/MemberBadges";
import { memberDisplayName } from "../../utils/memberName";
import type { Member } from "../../types/api";

const aide = createDataTableColumnHelper<Member>();

/** Les données de la table tant qu'elle n'en a pas (une référence stable). */
export const AUCUN_MEMBRE: Member[] = [];

/** Colonnes de la table des membres d'un groupe, partagées par sa fiche et son squelette (qui
 *  en montre les vrais en-têtes). Liste chargée en entier : tri côté client. */
export const COLONNES_MEMBRES_GROUPE = aide.columns([
  aide.accessor((m) => memberDisplayName(m), {
    id: "name",
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Nom" />,
    meta: { libelle: "Nom" },
    // Un vrai lien : le clic de ligne n'est qu'un raccourci à la souris.
    cell: ({ row }) => (
      <DataTableCellLink href={`/members/${row.original.id}`}>
        {memberDisplayName(row.original)}
      </DataTableCellLink>
    ),
  }),
  aide.accessor("email", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="E-mail" />,
    meta: { libelle: "E-mail" },
  }),
  aide.accessor("status", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Statut" />,
    meta: { libelle: "Statut" },
    cell: ({ row }) => <MemberStatusBadge status={row.original.status} />,
  }),
]);
