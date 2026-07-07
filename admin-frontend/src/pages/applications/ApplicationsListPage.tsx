import { useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApplications } from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { BoolBadge } from "../../components/StatusBadge";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApplicationFormModal } from "./ApplicationFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { Application } from "../../types/api";

export function ApplicationsListPage() {
  return (
    <RequirePermission anyOf={["apps.read"]}>
      <ApplicationsListPageContent />
    </RequirePermission>
  );
}

function ApplicationsListPageContent() {
  const applicationsQuery = useApplications();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("apps.manage");
  const [showCreate, setShowCreate] = useState(false);

  function openEdit(e: MouseEvent<HTMLTableRowElement>, a: Application) {
    if (!isRowActivation(e) || !canManage) return;
    setEditing(a);
  }
  const [editing, setEditing] = useState<Application | null>(null);
  const [toDelete, setToDelete] = useState<Application | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["applications"] });

  const createMutation = useMutation({
    mutationFn: applicationsApi.create,
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: { name: string; description: string; base_url: string }) =>
      applicationsApi.update(editing!.id, values),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      applicationsApi.setActive(id, isActive),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => applicationsApi.remove(id),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Applications satellites</h1>
          <p>Applications déclarées pouvant consommer l'API centrale.</p>
        </div>
        <PermissionGate permission="apps.manage">
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            + Déclarer une application
          </button>
        </PermissionGate>
      </div>

      <div className="card">
        {applicationsQuery.isLoading ? (
          <Loading />
        ) : applicationsQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={applicationsQuery.error} />
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>Code</th>
                  <th>URL</th>
                  <th>État</th>
                  <th />
                  <th />
                </tr>
              </thead>
              <tbody>
                {applicationsQuery.data?.items.map((a) => (
                  <tr
                    key={a.id}
                    className={canManage ? "clickable-row" : undefined}
                    onClick={(e) => openEdit(e, a)}
                  >
                    <td>{a.name}</td>
                    <td className="mono">{a.code}</td>
                    <td className="text-muted">{a.base_url || "—"}</td>
                    <td>
                      <BoolBadge value={a.is_active} trueLabel="Active" falseLabel="Révoquée" />
                    </td>
                    <td>
                      <PermissionGate permission="apps.manage">
                        <button type="button" className="btn btn-sm" onClick={() => setEditing(a)}>
                          Modifier
                        </button>
                      </PermissionGate>
                    </td>
                    <td style={{ display: "flex", gap: 6 }}>
                      <PermissionGate permission="apps.manage">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={toggleActiveMutation.isPending}
                          onClick={() =>
                            toggleActiveMutation.mutate({ id: a.id, isActive: !a.is_active })
                          }
                        >
                          {a.is_active ? "Révoquer" : "Réactiver"}
                        </button>
                      </PermissionGate>
                      <PermissionGate permission="apps.manage">
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setToDelete(a)}
                        >
                          Supprimer
                        </button>
                      </PermissionGate>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate ? (
        <ApplicationFormModal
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
        <ApplicationFormModal
          mode="edit"
          initial={editing}
          busy={updateMutation.isPending}
          error={updateMutation.error}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutate(values)}
        />
      ) : null}

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer l'application"
          message={`Supprimer "${toDelete.name}" ? Elle ne pourra plus appeler l'API.`}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.id)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </div>
  );
}
