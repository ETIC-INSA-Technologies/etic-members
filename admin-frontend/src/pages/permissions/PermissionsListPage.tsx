import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  DataTable,
  DataTableCellLink,
  DataTablePagination,
  DataTableSelectFilter,
  DataTableToolbar,
  ErrorBanner,
  PageContainer,
  PageHeader,
  createDataTableColumnHelper,
  dataTableActionsColumn,
  useDataTable,
  useListUrlState,
  useServerPagination,
} from "@etic-insa/ui";
import type { DataTableUnite } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { usePermissionPrefixes, usePermissions } from "../../hooks/usePermissions";
import { useAppLabel } from "../../hooks/useAppLabel";
import { permissionsApi } from "../../api/permissions";
import { CriticalRowActions } from "../../components/CriticalRowActions";
import type { CriticalRowConfig, CriticalRowState } from "../../components/CriticalRowActions";
import { CoreShield, CriticalLock } from "../../components/MemberBadges";
import { RequirePermission } from "../../components/RequirePermission";
import { useConfirmableDeleteAction } from "../../hooks/useConfirmableDelete";
import { useCriticalToggle } from "../../hooks/useCriticalToggle";
import { permissionDeleteConflictMessage } from "../../utils/deleteConflict";
import { PermissionFormModal } from "./PermissionFormModal";
import { useAuth } from "../../auth/AuthContext";
import type { Permission } from "../../types/api";

export function PermissionsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <PermissionsListPageContent />
    </RequirePermission>
  );
}

const ROW_CONFIG: CriticalRowConfig<Permission> = {
  nature: "Permission",
  demonstratif: "cette permission",
  titreSuppression: "Supprimer la permission",
  nom: (p) => p.code,
  question: (p, conflict) =>
    conflict
      ? permissionDeleteConflictMessage(conflict, p.code)
      : `Supprimer « ${p.code} » ? Cette action est journalisée.`,
};

/** Ce que les cellules lisent de la page (voir `CriticalRowState`), plus la modification. */
interface RowState extends CriticalRowState<Permission> {
  canEdit: (permission: Permission) => boolean;
  onEdit: (permission: Permission) => void;
}

const RowContext = createContext<RowState | null>(null);

/** Le code ouvre la modification : un vrai bouton, le clic de ligne n'est qu'un raccourci. */
function PermissionCode({ permission }: { permission: Permission }) {
  const state = useContext(RowContext);
  return (
    <span className="inline-flex items-center gap-1.5">
      {state?.canEdit(permission) ? (
        <DataTableCellLink
          aria-haspopup="dialog"
          className="font-mono text-xs font-normal"
          onClick={() => state.onEdit(permission)}
        >
          {permission.code}
        </DataTableCellLink>
      ) : (
        <span className="font-mono text-xs">{permission.code}</span>
      )}
      {permission.is_system ? <CriticalLock /> : null}
      {permission.is_core ? <CoreShield /> : null}
    </span>
  );
}

function PermissionRowActions({ permission }: { permission: Permission }) {
  const state = useContext(RowContext);
  return state ? (
    <CriticalRowActions item={permission} state={state} config={ROW_CONFIG} />
  ) : null;
}

// Pas de tri côté serveur : la clé n'existe que pour `useListUrlState`, jamais écrite dans l'URL.
const CLES_TRI = ["code"] as const;
const AUCUNE: Permission[] = [];
const UNITE: DataTableUnite = { singulier: "permission", pluriel: "permissions" };
const aide = createDataTableColumnHelper<Permission>();
// Pas de tri : l'API n'en propose pas, et trier la seule page affichée tromperait.
const COLONNES = aide.columns([
  aide.accessor("code", {
    header: "Code",
    enableSorting: false,
    cell: ({ row }) => <PermissionCode permission={row.original} />,
  }),
  aide.accessor("name", { header: "Nom", enableSorting: false }),
  aide.accessor((p) => p.description ?? "", {
    id: "description",
    header: "Description",
    enableSorting: false,
    meta: { className: "min-w-48 whitespace-normal text-muted-foreground" },
    cell: ({ row }) => row.original.description || "—",
  }),
  dataTableActionsColumn<Permission>({
    actions: (p) => <PermissionRowActions permission={p} />,
  }),
]);

function PermissionsListPageContent() {
  // Page, taille et application filtrée vivent dans l'URL : revenir en arrière retrouve la liste.
  const [params, setParams] = useSearchParams();
  const liste = useListUrlState({
    params,
    onParamsChange: (p) => setParams(p, { replace: true }),
    clesTri: CLES_TRI,
    tri: "code",
    sens: "asc",
  });
  const { decalage: offset, limite: pageSize } = liste;
  // "" = toutes les applications ; sinon un préfixe d'app (ex. "eticmembers").
  const appFilter = liste.filtre("app");
  const permissionsQuery = usePermissions({
    limit: pageSize,
    offset,
    app: appFilter || undefined,
  });
  // Compteur et pagination de la page reçue ; un décalage au-delà du total (lien vers une page
  // qui n'existe plus) ramène à la dernière page.
  const page = useServerPagination({
    decalage: offset,
    limite: pageSize,
    onDecalageChange: liste.definirDecalage,
    onLimiteChange: liste.definirLimite,
    requete: permissionsQuery,
    unite: UNITE,
    feminin: true,
  });
  const prefixesQuery = usePermissionPrefixes();
  const queryClient = useQueryClient();
  const { isSuperadmin } = useAuth();

  // Show the application's display name (ex. "ETIC Members") for a prefix, not its raw code.
  const appLabel = useAppLabel();

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Permission | null>(null);

  const items = permissionsQuery.data?.items ?? AUCUNE;
  const table = useDataTable({ donnees: items, colonnes: COLONNES, idLigne: (p) => p.id });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["permissions"] });

  const createMutation = useMutation({
    mutationFn: permissionsApi.create,
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: { name: string; description: string }) =>
      permissionsApi.update(editing!.id, values),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deletion = useConfirmableDeleteAction((permission: Permission, confirm: boolean) =>
    permissionsApi.remove(permission.id, confirm),
  );
  const onDeleted = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["permissions"] });
    // The cascade detached the permission from the groups and applications using it.
    queryClient.invalidateQueries({ queryKey: ["groups"] });
    queryClient.invalidateQueries({ queryKey: ["applications"] });
  }, [queryClient]);

  // Only a super administrateur may add/remove the "critique" (is_system) tag.
  const criticalMutation = useCriticalToggle<Permission>({
    queryKey: ["permissions"],
    mutationFn: (p, isCritical) => permissionsApi.update(p.id, { is_system: isCritical }),
  });
  const toggleCritical = criticalMutation.mutate;
  const pendingCriticalId = criticalMutation.isPending
    ? criticalMutation.variables?.id
    : undefined;

  // A critique permission stays locked to super admins, for the row click as for its code.
  const canEdit = useCallback((p: Permission) => !(p.is_system && !isSuperadmin), [isSuperadmin]);
  const rowState = useMemo<RowState>(
    () => ({
      isSuperadmin,
      pendingCriticalId,
      canEdit,
      onEdit: setEditing,
      onToggleCritical: toggleCritical,
      deletion,
      onDeleted,
    }),
    [isSuperadmin, pendingCriticalId, canEdit, toggleCritical, deletion, onDeleted],
  );

  return (
    <PageContainer>
      <PageHeader
        titre="Permissions"
        description="Droits d'accès attribués aux groupes de membres et aux applications satellites."
        actions={
          <Button onClick={() => setShowCreate(true)}>
            <PlusIcon data-icon="inline-start" />
            Créer une permission
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        <ErrorBanner erreur={criticalMutation.error} />

        <DataTableToolbar
          filtres={
            <DataTableSelectFilter
              libelle="Filtrer par application"
              libelleTous="Toutes les applications"
              valeur={appFilter || null}
              onValeurChange={(valeur) => liste.definirFiltre("app", valeur ?? "")}
              options={(prefixesQuery.data?.items ?? []).map((prefix) => ({
                valeur: prefix,
                libelle: appLabel(prefix),
              }))}
            />
          }
          filtresActifs={liste.filtresActifs}
          onReinitialiser={liste.reinitialiserFiltres}
          compteur={page.compteur}
        />

        <RowContext.Provider value={rowState}>
          <DataTable
            table={table}
            libelle="Permissions"
            requete={permissionsQuery}
            lignesChargement={pageSize}
            vide="Aucune permission."
            unite={UNITE}
            feminin
            onActiverLigne={(p) => {
              if (canEdit(p)) setEditing(p);
            }}
          />
        </RowContext.Provider>

        {page.pagination ? <DataTablePagination {...page.pagination} /> : null}
      </div>

      {showCreate ? (
        <PermissionFormModal
          mode="create"
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutateAsync(values)}
        />
      ) : null}

      {editing ? (
        <PermissionFormModal
          mode="edit"
          initial={editing}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) =>
            updateMutation.mutateAsync({ name: values.name, description: values.description })
          }
        />
      ) : null}
    </PageContainer>
  );
}
