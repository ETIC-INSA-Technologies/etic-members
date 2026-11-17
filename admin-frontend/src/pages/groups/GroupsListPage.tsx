import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  DataTable,
  DataTableCellLink,
  DataTableColumnHeader,
  ErrorBanner,
  PageContainer,
  PageHeader,
  createDataTableColumnHelper,
  dataTableActionsColumn,
  useDataTable,
  EmptyValue,
} from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { useGroups } from "../../hooks/useGroups";
import { groupsApi } from "../../api/groups";
import { CriticalRowActions } from "../../components/CriticalRowActions";
import type { CriticalRowConfig, CriticalRowState } from "../../components/CriticalRowActions";
import { CoreShield, CriticalLock } from "../../components/MemberBadges";
import { RequirePermission } from "../../components/RequirePermission";
import { useConfirmableDeleteAction } from "../../hooks/useConfirmableDelete";
import { useCriticalToggle } from "../../hooks/useCriticalToggle";
import { groupDeleteConflictMessage } from "../../utils/deleteConflict";
import { GroupFormModal } from "./GroupFormModal";
import type { GroupFormValues } from "./GroupFormModal";
import { useAuth } from "../../auth/AuthContext";
import type { Group } from "../../types/api";

export function GroupsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <GroupsListPageContent />
    </RequirePermission>
  );
}

const ROW_CONFIG: CriticalRowConfig<Group> = {
  nature: "Groupe",
  demonstratif: "ce groupe",
  titreSuppression: "Supprimer le groupe",
  nom: (g) => g.name,
  question: (g, conflict) =>
    conflict
      ? groupDeleteConflictMessage(conflict, g.name)
      : `Supprimer le groupe « ${g.name} » ? Cette action est journalisée.`,
};

const RowActionsContext = createContext<CriticalRowState<Group> | null>(null);

function GroupRowActions({ group }: { group: Group }) {
  const state = useContext(RowActionsContext);
  return state ? <CriticalRowActions item={group} state={state} config={ROW_CONFIG} /> : null;
}

const AUCUN: Group[] = [];
const aide = createDataTableColumnHelper<Group>();
// Liste chargée en entier : tri côté client.
const COLONNES = aide.columns([
  aide.accessor("name", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Nom" />,
    meta: { libelle: "Nom" },
    // Un vrai lien : le clic de ligne n'est qu'un raccourci à la souris.
    cell: ({ row }) => (
      <span className="inline-flex items-center gap-1.5">
        <DataTableCellLink href={`/groups/${row.original.id}`}>
          {row.original.name}
        </DataTableCellLink>
        {row.original.is_system ? <CriticalLock /> : null}
        {row.original.is_core ? <CoreShield /> : null}
      </span>
    ),
  }),
  aide.accessor("code", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Code" />,
    meta: { libelle: "Code" },
    cell: ({ row }) => <span className="font-mono text-xs">{row.original.code}</span>,
  }),
  aide.accessor((g) => g.description ?? "", {
    id: "description",
    header: "Description",
    enableSorting: false,
    meta: { className: "min-w-48 whitespace-normal text-muted-foreground" },
    cell: ({ row }) => row.original.description || <EmptyValue />,
  }),
  dataTableActionsColumn<Group>({ actions: (g) => <GroupRowActions group={g} /> }),
]);

function GroupsListPageContent() {
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const { isSuperadmin } = useAuth();
  const navigate = useNavigate();
  const [showCreate, setShowCreate] = useState(false);

  const table = useDataTable({
    donnees: groupsQuery.data?.items ?? AUCUN,
    colonnes: COLONNES,
    idLigne: (g) => g.id,
  });

  // The group and its permissions are two separate endpoints, so the form's two halves are
  // submitted one after the other. Granting sequentially means a code the backend rejects
  // surfaces its own error rather than being lost among parallel calls; the group already
  // exists at that point and keeps whatever was granted before the failure.
  const createMutation = useMutation({
    mutationFn: async ({ permissions, ...payload }: GroupFormValues) => {
      const group = await groupsApi.create(payload);
      for (const code of permissions) {
        await groupsApi.assignPermission(group.id, code);
      }
      return group;
    },
    onSuccess: () => {
      setShowCreate(false);
      queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
  });

  // Only a super administrateur may add/remove the "critique" (is_system) tag.
  const criticalMutation = useCriticalToggle<Group>({
    queryKey: ["groups"],
    mutationFn: (g, isCritical) => groupsApi.update(g.id, { is_system: isCritical }),
  });
  const toggleCritical = criticalMutation.mutate;
  const pendingCriticalId = criticalMutation.isPending
    ? criticalMutation.variables?.id
    : undefined;

  const deletion = useConfirmableDeleteAction((group: Group, confirm: boolean) =>
    groupsApi.remove(group.id, confirm),
  );
  const onDeleted = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["groups"] });
    // Members list and detail both cache group membership, which the cascade changed.
    queryClient.invalidateQueries({ queryKey: ["members"] });
  }, [queryClient]);

  const rowActions = useMemo<CriticalRowState<Group>>(
    () => ({
      isSuperadmin,
      pendingCriticalId,
      onToggleCritical: toggleCritical,
      deletion,
      onDeleted,
    }),
    [isSuperadmin, pendingCriticalId, toggleCritical, deletion, onDeleted],
  );

  return (
    <PageContainer>
      <PageHeader
        titre="Groupes"
        description="Ensembles de membres auxquels on attribue des permissions."
        actions={
          <Button onClick={() => setShowCreate(true)}>
            <PlusIcon data-icon="inline-start" />
            Créer un groupe
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        <ErrorBanner erreur={criticalMutation.error} />
        <RowActionsContext.Provider value={rowActions}>
          <DataTable
            table={table}
            libelle="Groupes"
            requete={groupsQuery}
            enChargement={groupsQuery.isLoading}
            // Quelques groupes (bureau, CA, superadmins…), lus en une fois : cinq lignes
            // fantômes plutôt que les dix par défaut, que la liste réelle ne remplit pas.
            lignesChargement={5}
            vide="Aucun groupe."
            onActiverLigne={(g) => navigate(`/groups/${g.id}`)}
          />
        </RowActionsContext.Provider>
      </div>

      {showCreate ? (
        <GroupFormModal
          mode="create"
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutateAsync(values)}
        />
      ) : null}
    </PageContainer>
  );
}
