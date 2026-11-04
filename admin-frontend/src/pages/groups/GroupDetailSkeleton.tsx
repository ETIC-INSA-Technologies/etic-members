import { DataTable, SectionCard, useDataTable } from "@etic-insa/ui";
import {
  SkeletonChips,
  SkeletonDetailHeader,
  SkeletonLine,
  SkeletonZone,
} from "../../components/Skeletons";
import { AUCUN_MEMBRE, COLONNES_MEMBRES_GROUPE } from "./groupMemberColumns";

/** Lignes fantômes de la table des membres : la taille d'un petit groupe (le bureau en a
 *  trois), pas celle des gros, dont la table s'allonge de toute façon à l'arrivée. */
const LIGNES_MEMBRES = 3;

/**
 * La fiche d'un groupe pendant son chargement, à sa forme : en-tête (fil d'Ariane, nom, code,
 * « Modifier » et « Plus d'actions »), description, puis les cartes des permissions (en
 * pastilles) et des membres (la vraie table, en-têtes compris, en chargement). La page est
 * réservée à qui gère les accès, qui voit toujours ses deux boutons.
 */
export function GroupDetailSkeleton() {
  const table = useDataTable({
    donnees: AUCUN_MEMBRE,
    colonnes: COLONNES_MEMBRES_GROUPE,
    idLigne: (m) => m.id,
  });

  return (
    <SkeletonZone>
      <SkeletonDetailHeader actions={["w-20", "size-9"]} />

      {/* La description, collée à l'en-tête comme dans la page. */}
      <SkeletonLine hauteur="-mt-2 h-5" barre="h-4 w-96 max-w-full" />

      <SectionCard titre="Permissions du groupe">
        <SkeletonChips largeurs={["w-52", "w-44", "w-48"]} />
      </SectionCard>

      <SectionCard titre="Membres du groupe">
        <DataTable
          table={table}
          libelle="Membres du groupe"
          enChargement
          lignesChargement={LIGNES_MEMBRES}
        />
      </SectionCard>
    </SkeletonZone>
  );
}
