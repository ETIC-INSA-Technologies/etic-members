import { useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApplications } from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { BoolBadge } from "../../components/StatusBadge";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApplicationFormModal } from "./ApplicationFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { Application } from "../../types/api";

export function ApplicationsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.apps.read"]}>
      <ApplicationsListPageContent />
    </RequirePermission>
  );
}

function ApplicationsListPageContent() {
  const applicationsQuery = useApplications();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.apps.manage");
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
      <PageHeader
        title="Applications satellites"
        subtitle="Applications déclarées pouvant consommer l'API centrale."
        actions={
          <PermissionGate permission="eticmembers.apps.manage">
            <Button variant="primary" onClick={() => setShowCreate(true)}>
              + Déclarer une application
            </Button>
          </PermissionGate>
        }
      />

      <div className="card">
        <QueryBoundary query={applicationsQuery} empty="Aucune application déclarée.">
          {(data) => (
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
                  {data.items.map((a) => (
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
                        <PermissionGate permission="eticmembers.apps.manage">
                          <Button size="sm" onClick={() => setEditing(a)}>
                            Modifier
                          </Button>
                        </PermissionGate>
                      </td>
                      <td style={{ display: "flex", gap: 6 }}>
                        <PermissionGate permission="eticmembers.apps.manage">
                          <Button
                            size="sm"
                            disabled={toggleActiveMutation.isPending}
                            onClick={() =>
                              toggleActiveMutation.mutate({ id: a.id, isActive: !a.is_active })
                            }
                          >
                            {a.is_active ? "Révoquer" : "Réactiver"}
                          </Button>
                        </PermissionGate>
                        <PermissionGate permission="eticmembers.apps.manage">
                          <Button size="sm" variant="danger" onClick={() => setToDelete(a)}>
                            Supprimer
                          </Button>
                        </PermissionGate>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </QueryBoundary>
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
