import { useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApplications } from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { BoolBadge } from "../../components/StatusBadge";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { RowActions } from "../../components/RowActions";
import { PlusIcon } from "../../components/Icons";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApplicationFormModal } from "./ApplicationFormModal";
import { isRowActivation } from "../../utils/rowActivation";
import type { Application } from "../../types/api";

export function ApplicationsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <ApplicationsListPageContent />
    </RequirePermission>
  );
}

function ApplicationsListPageContent() {
  const applicationsQuery = useApplications();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);

  function openEdit(e: MouseEvent<HTMLTableRowElement>, a: Application) {
    if (!isRowActivation(e)) return;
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
    mutationFn: (values: {
      name: string;
      description: string;
      base_url: string;
      sso_enabled: boolean;
      redirect_uris: string[];
    }) => applicationsApi.update(editing!.id, values),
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
          <Button className="btn-icon" variant="primary" onClick={() => setShowCreate(true)}>
            <PlusIcon />
            Déclarer une application
          </Button>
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
                    <th>SSO</th>
                    <th>État</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((a) => (
                    <tr key={a.id} className="clickable-row" onClick={(e) => openEdit(e, a)}>
                      <td>{a.name}</td>
                      <td className="mono">{a.code}</td>
                      <td className="text-muted">{a.base_url || "—"}</td>
                      <td>
                        <BoolBadge value={a.sso_enabled} trueLabel="Activé" falseLabel="—" />
                      </td>
                      <td>
                        <BoolBadge value={a.is_active} trueLabel="Active" falseLabel="Révoquée" />
                      </td>
                      <RowActions>
                        <Button
                          size="sm"
                          disabled={toggleActiveMutation.isPending}
                          onClick={() =>
                            toggleActiveMutation.mutate({ id: a.id, isActive: !a.is_active })
                          }
                        >
                          {a.is_active ? "Révoquer" : "Réactiver"}
                        </Button>
                        <DeleteButton label="cette application" onClick={() => setToDelete(a)} />
                      </RowActions>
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
          // The modal always returns `code`, but PATCH forbids it (immutable field):
          // strip it before sending.
          onSubmit={({ code: _code, ...values }) => updateMutation.mutate(values)}
        />
      ) : null}

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer l'application"
          message={`Supprimer « ${toDelete.name} » ? Elle ne pourra plus appeler l'API.`}
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.id)}
          onCancel={() => {
            setToDelete(null);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </div>
  );
}
