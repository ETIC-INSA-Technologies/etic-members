import { useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePermissionPrefixes, usePermissions } from "../../hooks/usePermissions";
import { useApplications } from "../../hooks/useApplications";
import { usePagination } from "../../hooks/usePagination";
import { permissionsApi } from "../../api/permissions";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { CoreBadge, CritiqueBadge } from "../../components/StatusBadge";
import { CritiqueToggleButton } from "../../components/CritiqueToggleButton";
import { PaginatedListControls } from "../../components/PaginatedListControls";
import { RowActions } from "../../components/RowActions";
import { Pagination } from "../../components/Pagination";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { PermissionFormModal } from "./PermissionFormModal";
import { useAuth } from "../../auth/AuthContext";
import { HOST_APP_CODE, HOST_APP_NAME } from "../../config";
import { isRowActivation } from "../../utils/rowActivation";
import type { Permission } from "../../types/api";

export function PermissionsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.read"]}>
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
  const applicationsQuery = useApplications();
  const queryClient = useQueryClient();
  const { isSuperadmin, hasPermission } = useAuth();

  // Show the application's display name (ex. "ETIC Members") for a prefix rather than
  // its raw code (ex. "eticmembers"); fall back to the code if no app matches.
  const appNameByCode = new Map<string, string>([
    [HOST_APP_CODE, HOST_APP_NAME],
    ...(applicationsQuery.data?.items ?? []).map((app): [string, string] => [app.code, app.name]),
  ]);
  const appLabel = (prefix: string) => appNameByCode.get(prefix) ?? prefix;

  function changeAppFilter(value: string) {
    setAppFilter(value);
    setOffset(0);
  }

  // A row opens the edit modal, mirroring the "Modifier" button's own guard:
  // needs manage rights, and a critique permission stays locked to super admins.
  const canEdit = (p: Permission) =>
    hasPermission("eticmembers.access.manage") && !(p.is_system && !isSuperadmin);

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

  const deleteMutation = useMutation({
    mutationFn: (id: string) => permissionsApi.remove(id),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

  // Only a super administrateur may add/remove the "critique" (is_system) tag.
  const critiqueMutation = useMutation({
    mutationFn: (p: Permission) => permissionsApi.update(p.id, { is_system: !p.is_system }),
    onSuccess: () => invalidate(),
  });

  return (
    <div className="page">
      <PageHeader
        title="Permissions"
        subtitle="Permissions disponibles dans le système RBAC."
        actions={
          <PermissionGate permission="eticmembers.access.manage">
            <Button variant="primary" onClick={() => setShowCreate(true)}>
              + Créer une permission
            </Button>
          </PermissionGate>
        }
      />

      {critiqueMutation.isError ? <ErrorBanner error={critiqueMutation.error} /> : null}

      <PaginatedListControls
        data={permissionsQuery.data}
        offset={offset}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        filters={
          <label className="page-size">
            <span className="text-muted">Application</span>
            <select value={appFilter} onChange={(e) => changeAppFilter(e.target.value)}>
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
              <table>
                <thead>
                  <tr>
                    <th>Code</th>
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
                      <td className="mono">
                        {p.code} {p.is_system ? <CritiqueBadge /> : null}{" "}
                        {p.is_core ? <CoreBadge /> : null}
                      </td>
                      <td>{p.name}</td>
                      <td className="text-muted">{p.description || "—"}</td>
                      <RowActions>
                        {isSuperadmin ? (
                          <CritiqueToggleButton
                            isCritique={!!p.is_system}
                            busy={critiqueMutation.isPending}
                            entityLabel="cette permission"
                            lockedReason={
                              p.is_core
                                ? "Permission indispensable à l'application : tag critique inamovible"
                                : undefined
                            }
                            onToggle={() => critiqueMutation.mutate(p)}
                          />
                        ) : null}
                        <PermissionGate permission="eticmembers.access.manage">
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={p.is_system || p.is_core}
                            title={
                              p.is_core
                                ? "Permission indispensable à l'application : suppression impossible"
                                : p.is_system
                                  ? "Permission critique : suppression bloquée"
                                  : undefined
                            }
                            onClick={() => setToDelete(p)}
                          >
                            Supprimer
                          </Button>
                        </PermissionGate>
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
          message={`Supprimer "${toDelete.code}" ? Cette action est journalisée.`}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.id)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </div>
  );
}
