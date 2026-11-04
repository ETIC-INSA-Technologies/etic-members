import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  DataTable,
  DataTableCellLink,
  DataTableColumnHeader,
  DataTablePagination,
  DataTableSelectFilter,
  DataTableToolbar,
  DataTableViewOptions,
  DeleteButton,
  EmptyState,
  SectionCard,
  createDataTableColumnHelper,
  dataTableActionsColumn,
  formaterDateHeure,
  useColumnPrefs,
  useDataTable,
} from "@etic-insa/ui";
import type { DataTableUnite, SortingState } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { usePositions } from "../../hooks/usePositions";
import { positionsApi } from "../../api/positions";
import { BoardBadge, CriticalLock } from "../../components/MemberBadges";
import { PermissionGate } from "../../components/PermissionGate";
import { compteurOuBarre } from "../../components/Skeletons";
import { useAuth } from "../../auth/AuthContext";
import { usePoles } from "../../hooks/usePoles";
import { useGroups } from "../../hooks/useGroups";
import { toSnakeCode } from "../../utils/slug";
import { positionCategoryLabel } from "../../types/api";
import type { Position } from "../../types/api";
import { PositionFormModal } from "./PositionFormModal";
import type { PositionFormValues } from "./PositionFormModal";

/** Sorted by name by default. The badge/aggregate/action columns do not sort: their headers
 * are blank or hold a list, so there is nothing sensible to order by. */
const DEFAULT_SORT: SortingState = [{ id: "name", desc: false }];

/** Optional columns next to the always-present "Nom" (keys stored by `useColumnPrefs`). */
const ALL_KEYS = ["pole", "category", "is_board", "groups", "actions", "created_at", "updated_at"];
const FIXED_LEADING = ["name"];
const DEFAULT_VISIBLE = ["pole", "category", "is_board", "groups", "actions"];

const AUCUN: Position[] = [];
const UNITE: DataTableUnite = { singulier: "poste", pluriel: "postes" };
/** Lignes fantômes : une page de la liste, qui en compte une quinzaine. */
const LIGNES_CHARGEMENT = 15;
const aide = createDataTableColumnHelper<Position>();

function AddPositionButton({ onClick }: { onClick: () => void }) {
  return (
    <PermissionGate permission="eticmembers.org.manage">
      <Button onClick={onClick}>
        <PlusIcon data-icon="inline-start" />
        Ajouter un poste
      </Button>
    </PermissionGate>
  );
}

export function PositionsSection() {
  const positionsQuery = usePositions();
  const polesQuery = usePoles();
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.org.manage");

  const [poleFilter, setPoleFilter] = useState("");
  const [tri, setTri] = useState<SortingState>(DEFAULT_SORT);

  // Positions carry the pole *code*; show its human label (fall back to the code).
  const poleNameByCode = useMemo(
    () => new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name])),
    [polesQuery.data],
  );
  // Same for the mandatory groups: the position carries codes, the badges show names.
  const groupNameByCode = useMemo(
    () => new Map((groupsQuery.data?.items ?? []).map((g) => [g.code, g.name])),
    [groupsQuery.data],
  );

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Position | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["positions"] });

  const createMutation = useMutation({
    mutationFn: (values: PositionFormValues) =>
      positionsApi.create({
        code: toSnakeCode(values.name),
        name: values.name,
        description: values.description || null,
        category: values.category,
        pole: values.pole,
        groups: values.groups,
      }),
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: PositionFormValues) =>
      positionsApi.update(editing!.code, {
        name: values.name,
        description: values.description || null,
        category: values.category,
        pole: values.pole,
        groups: values.groups,
      }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (code: string) => positionsApi.remove(code),
    onSuccess: invalidate,
  });
  // Méthodes stables d'une mutation (l'objet renvoyé, lui, change à chaque rendu).
  const { mutateAsync: removePosition, reset: resetRemove } = deleteMutation;

  // The actions column exists only for managers: absent from the table and from the picker.
  const { optionsTableau } = useColumnPrefs({
    cle: "position-columns",
    colonnes: ALL_KEYS,
    visiblesParDefaut: DEFAULT_VISIBLE,
    disponibles: canManage ? ALL_KEYS : ALL_KEYS.filter((k) => k !== "actions"),
    fixesEnTete: FIXED_LEADING,
  });

  // The endpoint returns every position at once: the table filters, sorts and pages them
  // client-side. Sorting compares the *displayed* values (pole and category render as human
  // labels), in French alphabetical order; ISO timestamps sort as plain text.
  const colonnes = useMemo(() => {
    const actions = dataTableActionsColumn<Position>({
      // Masquable par « Colonnes » : elle fait partie des préférences de la liste.
      enableHiding: true,
      actions: (p) => (
        <DeleteButton
          libelle="ce poste"
          verrou={
            p.is_critical
              ? "Poste critique : retirez ses groupes critiques pour le supprimer"
              : undefined
          }
          confirmation={{
            titre: "Supprimer le poste",
            description: `Supprimer le poste « ${p.name} » ?`,
          }}
          onOuvertChange={(ouvert) => {
            if (!ouvert) resetRemove();
          }}
          onSupprimer={() => removePosition(p.code)}
        />
      ),
    });
    return aide.columns([
      aide.accessor("name", {
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Nom" />,
        meta: { libelle: "Nom" },
        enableHiding: false,
        sortFn: "texteFr",
        cell: ({ row }) => {
          const p = row.original;
          return (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              {/* Le clic de ligne n'est qu'un raccourci à la souris : le nom ouvre aussi la
                  modification au clavier. */}
              {canManage ? (
                <DataTableCellLink aria-haspopup="dialog" onClick={() => setEditing(p)}>
                  {p.name}
                </DataTableCellLink>
              ) : (
                p.name
              )}
              {p.is_critical ? (
                <CriticalLock title="Poste critique : il accorde un groupe critique, et reste protégé contre la suppression tant que c'est le cas" />
              ) : null}
            </span>
          );
        },
      }),
      aide.accessor((p) => poleNameByCode.get(p.pole) ?? p.pole, {
        id: "pole",
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Pôle" />,
        meta: { libelle: "Pôle" },
        sortFn: "texteFr",
        // Le filtre donne le code du pôle ; la cellule affiche son nom.
        filterFn: (row, _id, code: string) => row.original.pole === code,
      }),
      aide.accessor((p) => positionCategoryLabel(p.category), {
        id: "category",
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Catégorie" />,
        meta: { libelle: "Catégorie" },
        sortFn: "texteFr",
      }),
      aide.display({
        id: "is_board",
        // En-tête vide : le badge se lit seul. Son nom reste dit aux lecteurs d'écran.
        header: () => <span className="sr-only">Conseil d'administration</span>,
        meta: { libelle: "Tag CA" },
        // Only board positions are tagged: a grey « CA » on every other row read as noise.
        cell: ({ row }) => (row.original.is_board ? <BoardBadge isBoard /> : null),
      }),
      aide.display({
        id: "groups",
        header: "Groupes obligatoires",
        meta: { libelle: "Groupes obligatoires" },
        cell: ({ row }) =>
          row.original.groups.length === 0 ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className="flex flex-wrap gap-1">
              {row.original.groups.map((code) => (
                <Badge key={code} variant="secondary" title={code}>
                  {groupNameByCode.get(code) ?? code}
                </Badge>
              ))}
            </span>
          ),
      }),
      aide.accessor("created_at", {
        header: ({ column }) => (
          <DataTableColumnHeader column={column} libelle="Date de création" />
        ),
        meta: { libelle: "Date de création" },
        cell: ({ getValue }) => formaterDateHeure(getValue()),
      }),
      aide.accessor("updated_at", {
        header: ({ column }) => (
          <DataTableColumnHeader column={column} libelle="Date de modification" />
        ),
        meta: { libelle: "Date de modification" },
        cell: ({ getValue }) => formaterDateHeure(getValue()),
      }),
      ...(canManage ? [actions] : []),
    ]);
  }, [canManage, poleNameByCode, groupNameByCode, removePosition, resetRemove]);

  const filtres = useMemo(
    () => (poleFilter ? [{ id: "pole", value: poleFilter }] : []),
    [poleFilter],
  );

  const table = useDataTable({
    donnees: positionsQuery.data?.items ?? AUCUN,
    colonnes,
    idLigne: (p) => p.id,
    paginationClient: true,
    filtresColonnes: filtres,
    tri,
    onTriChange: (maj) => {
      const suivant = typeof maj === "function" ? maj(tri) : maj;
      // Pas de « sans tri » : l'ordre par défaut (nom croissant) reprend.
      setTri(suivant.length > 0 ? suivant : DEFAULT_SORT);
    },
    ...optionsTableau,
  });

  // La barre d'outils et le tableau restent montés pendant le chargement : le tableau (en-têtes
  // et cadre réels) montre des lignes fantômes et annonce « Chargement… », le compteur, qui
  // dirait « 0 poste », cède la place à une barre.
  const chargement = positionsQuery.isLoading;
  const { compteur, barre: barreCompteur } = compteurOuBarre(
    chargement,
    positionsQuery.data ? { table, unite: UNITE } : undefined,
  );

  return (
    <SectionCard
      titre="Postes"
      actions={<AddPositionButton onClick={() => setShowCreate(true)} />}
    >
      <div className="flex flex-col gap-4">
        {positionsQuery.data?.items.length === 0 ? (
          // Sans bouton : celui de l'en-tête de la carte est juste au-dessus.
          <EmptyState titre="Aucun poste défini." />
        ) : (
          <>
            <DataTableToolbar
              filtres={
                <DataTableSelectFilter
                  libelle="Filtrer par pôle"
                  libelleTous="Tous les pôles"
                  valeur={poleFilter || null}
                  onValeurChange={(valeur) => setPoleFilter(valeur ?? "")}
                  options={(polesQuery.data?.items ?? []).map((pole) => ({
                    valeur: pole.code,
                    libelle: pole.name,
                  }))}
                />
              }
              filtresActifs={poleFilter ? 1 : 0}
              onReinitialiser={() => setPoleFilter("")}
              compteur={compteur}
            >
              {barreCompteur}
              <DataTableViewOptions table={table} />
            </DataTableToolbar>
            <DataTable
              table={table}
              libelle="Postes"
              requete={positionsQuery}
              enChargement={chargement}
              lignesChargement={LIGNES_CHARGEMENT}
              vide="Aucun poste pour ces critères."
              unite={UNITE}
              onActiverLigne={canManage ? (p) => setEditing(p) : undefined}
            />
            {positionsQuery.data ? <DataTablePagination table={table} /> : null}
          </>
        )}
      </div>

      {showCreate ? (
        <PositionFormModal
          mode="create"
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutateAsync(values)}
        />
      ) : null}

      {editing ? (
        <PositionFormModal
          mode="edit"
          initial={{
            name: editing.name,
            category: editing.category,
            pole: editing.pole,
            description: editing.description ?? "",
            groups: editing.groups,
          }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutateAsync(values)}
        />
      ) : null}
    </SectionCard>
  );
}
