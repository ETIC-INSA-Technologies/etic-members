import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePoles } from "../../hooks/usePoles";
import { polesApi } from "../../api/poles";
import { Button } from "../../components/Button";
import { RowActions } from "../../components/RowActions";
import { ErrorBanner } from "../../components/ErrorBanner";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useAuth } from "../../auth/AuthContext";
import type { Pole } from "../../types/api";
import { PoleFormModal } from "./PoleFormModal";
import type { PoleFormValues } from "./PoleFormModal";

/** snake_case code derived from a pole's display name (used at creation only). */
function toCode(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "_");
}

export function PolesSection() {
  const polesQuery = usePoles();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.settings.manage");

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Pole | null>(null);
  const [toDelete, setToDelete] = useState<Pole | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["poles"] });

  const createMutation = useMutation({
    mutationFn: (values: PoleFormValues) =>
      polesApi.create({ code: toCode(values.name), name: values.name }),
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: PoleFormValues) =>
      polesApi.update(editing!.code, { name: values.name }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (code: string) => polesApi.remove(code),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

  return (
    <>
      <div className="card-header">
        <h2>Pôles</h2>
        <PermissionGate permission="eticmembers.settings.manage">
          <Button variant="primary" onClick={() => setShowCreate(true)}>
            + Ajouter un pôle
          </Button>
        </PermissionGate>
      </div>

      {deleteMutation.isError ? <ErrorBanner error={deleteMutation.error} /> : null}

      <QueryBoundary query={polesQuery} empty="Aucun pôle défini.">
        {(data) => (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>Code</th>
                  <PermissionGate permission="eticmembers.settings.manage">
                    <th className="col-actions" aria-label="Actions" />
                  </PermissionGate>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr
                    key={p.id}
                    className={canManage ? "clickable-row" : undefined}
                    onClick={canManage ? () => setEditing(p) : undefined}
                  >
                    <td>{p.name}</td>
                    <td className="mono">{p.code}</td>
                    <PermissionGate permission="eticmembers.settings.manage">
                      <RowActions>
                        <Button size="sm" variant="danger" onClick={() => setToDelete(p)}>
                          Supprimer
                        </Button>
                      </RowActions>
                    </PermissionGate>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryBoundary>

      {showCreate ? (
        <PoleFormModal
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
        <PoleFormModal
          mode="edit"
          busy={updateMutation.isPending}
          error={updateMutation.error}
          initial={{ name: editing.name }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutate(values)}
        />
      ) : null}

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer le pôle"
          message={`Supprimer le pôle « ${toDelete.name} » ?`}
          confirmLabel="Supprimer"
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.code)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </>
  );
}
