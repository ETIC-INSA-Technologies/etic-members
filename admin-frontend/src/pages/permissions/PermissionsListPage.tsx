import { useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePermissions } from "../../hooks/usePermissions";
import { usePagination } from "../../hooks/usePagination";
import { permissionsApi } from "../../api/permissions";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { ListControls } from "../../components/ListControls";
import { Pagination } from "../../components/Pagination";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { PermissionFormModal } from "./PermissionFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { Permission } from "../../types/api";

export function PermissionsListPage() {
  return (
    <RequirePermission anyOf={["permissions.read"]}>
      <PermissionsListPageContent />
    </RequirePermission>
  );
}

function PermissionsListPageContent() {
  const { pageSize, setPageSize, offset, setOffset } = usePagination(25);
  const permissionsQuery = usePermissions({ limit: pageSize, offset });
  const queryClient = useQueryClient();
  const { isSuperadmin, hasPermission } = useAuth();

  // A row opens the edit modal, mirroring the "Modifier" button's own guard:
  // needs manage rights, and a critique permission stays locked to super admins.
  const canEdit = (p: Permission) =>
    hasPermission("permissions.manage") && !(p.is_system && !isSuperadmin);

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
      <div className="page-header">
        <div>
          <h1>Permissions</h1>
          <p>Permissions disponibles dans le système RBAC.</p>
        </div>
        <PermissionGate permission="permissions.manage">
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            + Créer une permission
          </button>
        </PermissionGate>
      </div>

      {critiqueMutation.isError ? <ErrorBanner error={critiqueMutation.error} /> : null}

      {permissionsQuery.data ? (
        <ListControls
          total={permissionsQuery.data.total}
          offset={offset}
          count={permissionsQuery.data.items.length}
          pageSize={pageSize}
          onPageSizeChange={setPageSize}
        />
      ) : null}

      <div className="card">
        {permissionsQuery.isLoading ? (
          <Loading />
        ) : permissionsQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={permissionsQuery.error} />
          </div>
        ) : (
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
                {permissionsQuery.data?.items.map((p) => (
                  <tr
                    key={p.id}
                    className={canEdit(p) ? "clickable-row" : undefined}
                    onClick={(e) => openEdit(e, p)}
                  >
                    <td className="mono">
                      {p.code} {p.is_system ? <span className="badge">critique</span> : null}
                    </td>
                    <td>{p.name}</td>
                    <td className="text-muted">{p.description || "—"}</td>
                    <td>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        {isSuperadmin ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={critiqueMutation.isPending}
                            onClick={() => critiqueMutation.mutate(p)}
                            title={
                              p.is_system
                                ? "Retirer le tag critique"
                                : "Marquer cette permission comme critique"
                            }
                          >
                            {p.is_system ? "Retirer critique" : "Marquer critique"}
                          </button>
                        ) : null}
                        <PermissionGate permission="permissions.manage">
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={p.is_system}
                            title={p.is_system ? "Permission critique : suppression bloquée" : undefined}
                            onClick={() => setToDelete(p)}
                          >
                            Supprimer
                          </button>
                        </PermissionGate>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
