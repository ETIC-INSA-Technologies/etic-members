import { useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePermissionPrefixes, usePermissions } from "../../hooks/usePermissions";
import { useAppLabel } from "../../hooks/useAppLabel";
import { usePagination } from "../../hooks/usePagination";
import { permissionsApi } from "../../api/permissions";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { PlusIcon } from "../../components/Icons";
import { ErrorBanner } from "../../components/ErrorBanner";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { CoreShield, CriticalLock } from "../../components/StatusBadge";
import { CriticalToggleButton } from "../../components/CriticalToggleButton";
import { PaginatedListControls } from "../../components/PaginatedListControls";
import { RowActions } from "../../components/RowActions";
import { Pagination } from "../../components/Pagination";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useConfirmableDelete } from "../../hooks/useConfirmableDelete";
import { useCriticalToggle } from "../../hooks/useCriticalToggle";
import { permissionDeleteConflictMessage } from "../../utils/deleteConflict";
import { PermissionFormModal } from "./PermissionFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { Permission } from "../../types/api";

export function PermissionsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <PermissionsListPageContent />
    </RequirePermission>
  );
}

function PermissionsListPageContent() {
  const { pageSize, setPageSize, offset, setOffset } = usePagination(25);
  // "" = toutes les applications ; sinon un préfixe d'app (ex. "eticmembers").
  const [appFilter, setAppFilter] = useState("");
  const permissionsQuery = usePermissions({
    limit: pageSize,
    offset,
    app: appFilter || undefined,
  });
  const prefixesQuery = usePermissionPrefixes();
  const queryClient = useQueryClient();
  const { isSuperadmin } = useAuth();

  // Show the application's display name (ex. "ETIC Members") for a prefix, not its raw code.
  const appLabel = useAppLabel();

  function changeAppFilter(value: string) {
    setAppFilter(value);
    setOffset(0);
  }

  // A row opens the edit modal, mirroring the "Modifier" button's own guard:
  // a critique permission stays locked to super admins.
  const canEdit = (p: Permission) => !(p.is_system && !isSuperadmin);

  function openEdit(e: MouseEvent<HTMLTableRowElement>, p: Permission) {
    if (!isRowActivation(e) || !canEdit(p)) return;
    setEditing(p);
  }
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Permission | null>(null);
  const [toDelete, setToDelete] = useState<Permission | null>(null);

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

  const deleteMutation = useConfirmableDelete<Permission>({
    mutationFn: (permission, confirm) => permissionsApi.remove(permission.id, confirm),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
      // The cascade detached the permission from the groups and applications using it.
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      queryClient.invalidateQueries({ queryKey: ["applications"] });
    },
  });

  // Only a super administrateur may add/remove the "critique" (is_system) tag.
  const criticalMutation = useCriticalToggle<Permission>({
    queryKey: ["permissions"],
    mutationFn: (p, isCritical) => permissionsApi.update(p.id, { is_system: isCritical }),
  });

  return (
    <div className="page">
      <PageHeader
        title="Permissions"
        actions={
          <Button className="btn-icon" variant="primary" onClick={() => setShowCreate(true)}>
            <PlusIcon />
            Créer une permission
          </Button>
        }
      />

      {criticalMutation.isError ? <ErrorBanner error={criticalMutation.error} /> : null}

      <PaginatedListControls
        data={permissionsQuery.data}
        offset={offset}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        filters={
          <label className="page-size">
            <span className="text-muted">Application</span>
            <select name="app-filter" value={appFilter} onChange={(e) => changeAppFilter(e.target.value)}>
              <option value="">Toutes</option>
              {(prefixesQuery.data?.items ?? []).map((prefix) => (
                <option key={prefix} value={prefix}>
                  {appLabel(prefix)}
                </option>
              ))}
            </select>
          </label>
        }
      />

      <div className="card">
        <QueryBoundary query={permissionsQuery} empty="Aucune permission.">
          {(data) => (
            <div className="table-wrap">
              <table className="table-cards">
                <thead>
                  <tr>
                    <th className="col-code">Code</th>
                    <th>Nom</th>
                    <th>Description</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((p) => (
                    <tr
                      key={p.id}
                      className={canEdit(p) ? "clickable-row" : undefined}
                      onClick={(e) => openEdit(e, p)}
                    >
                      <td className="mono col-code">
                        {p.code} {p.is_system ? <CriticalLock /> : null}
                        {p.is_core ? <CoreShield /> : null}
                      </td>
                      <td data-label="Nom">{p.name}</td>
                      <td
                        className="text-muted col-description"
                        data-label="Description"
                        title={p.description || undefined}
                      >
                        {p.description || "—"}
                      </td>
                      <RowActions>
                        {isSuperadmin ? (
                          <CriticalToggleButton
                            isCritical={!!p.is_system}
                            busy={
                              criticalMutation.isPending && criticalMutation.variables?.id === p.id
                            }
                            entityLabel="cette permission"
                            lockedReason={
                              p.is_core
                                ? "Permission indispensable à l'application : tag critique inamovible"
                                : undefined
                            }
                            onToggle={() => criticalMutation.mutate(p)}
                          />
                        ) : null}
                        <DeleteButton
                          label="cette permission"
                          disabled={p.is_system || p.is_core}
                          lockedReason={
                            p.is_core
                              ? "Permission indispensable à l'application : suppression impossible"
                              : p.is_system
                                ? "Permission critique : suppression bloquée"
                                : undefined
                          }
                          onClick={() => setToDelete(p)}
                        />
                      </RowActions>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </QueryBoundary>
      </div>

      {permissionsQuery.data ? (
        <Pagination
          total={permissionsQuery.data.total}
          limit={pageSize}
          offset={offset}
          onOffsetChange={setOffset}
        />
      ) : null}

      {showCreate ? (
        <PermissionFormModal
          mode="create"
          busy={createMutation.isPending}
          error={createMutation.error}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutate(values)}
        />
      ) : null}

      {editing ? (
        <PermissionFormModal
          mode="edit"
          initial={editing}
          busy={updateMutation.isPending}
          error={updateMutation.error}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) =>
            updateMutation.mutate({ name: values.name, description: values.description })
          }
        />
      ) : null}

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer la permission"
          message={
            deleteMutation.conflict
              ? permissionDeleteConflictMessage(deleteMutation.conflict, toDelete.code)
              : `Supprimer « ${toDelete.code} » ? Cette action est journalisée.`
          }
          confirmLabel={deleteMutation.conflict ? "Supprimer quand même" : "Confirmer"}
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.confirm(toDelete)}
          onCancel={() => {
            setToDelete(null);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </div>
  );
}
