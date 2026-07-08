import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePositions } from "../../hooks/usePositions";
import { positionsApi } from "../../api/positions";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useAuth } from "../../auth/AuthContext";
import { positionCategoryLabel } from "../../types/api";
import type { Position } from "../../types/api";
import { PositionFormModal } from "./PositionFormModal";
import type { PositionFormValues } from "./PositionFormModal";

function toCode(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function PositionsSection() {
  const positionsQuery = usePositions();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.settings.manage");

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Position | null>(null);
  const [toDelete, setToDelete] = useState<Position | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["positions"] });

  const createMutation = useMutation({
    mutationFn: (values: PositionFormValues) =>
      positionsApi.create({
        code: toCode(values.name),
        name: values.name,
        description: values.description || null,
        category: values.category,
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
        groups: values.groups,
      }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (code: string) => positionsApi.remove(code),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

  return (
    <>
      <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2>Postes</h2>
        <PermissionGate permission="eticmembers.settings.manage">
          <Button variant="primary" onClick={() => setShowCreate(true)}>
            + Ajouter un poste
          </Button>
        </PermissionGate>
      </div>

      {updateMutation.isError ? <ErrorBanner error={updateMutation.error} /> : null}
      {deleteMutation.isError ? <ErrorBanner error={deleteMutation.error} /> : null}

      <QueryBoundary query={positionsQuery} empty="Aucun poste défini.">
        {(data) => (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>Catégorie</th>
                  <th>CA</th>
                  <th>Groupes obligatoires</th>
                  <PermissionGate permission="eticmembers.settings.manage">
                    <th className="col-actions">Actions</th>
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
                    <td>
                      {p.name}
                      {p.is_system ? <span className="text-muted"> (système)</span> : null}
                    </td>
                    <td>{positionCategoryLabel(p.category)}</td>
                    <td>{p.is_board ? "Oui" : "—"}</td>
                    <td>
                      <div className="chip-list">
                        {p.groups.length === 0 ? (
                          <span className="text-muted">—</span>
                        ) : (
                          p.groups.map((code) => (
                            <span className="chip" key={code}>
                              {code}
                            </span>
                          ))
                        )}
                      </div>
                    </td>
                    <PermissionGate permission="eticmembers.settings.manage">
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="row-actions">
                          <Button size="sm" onClick={() => setEditing(p)}>
                            Modifier
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={p.is_system}
                            onClick={() => setToDelete(p)}
                          >
                            Supprimer
                          </Button>
                        </div>
                      </td>
                    </PermissionGate>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryBoundary>

      {showCreate ? (
        <PositionFormModal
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
        <PositionFormModal
          mode="edit"
          busy={updateMutation.isPending}
          error={updateMutation.error}
          initial={{
            name: editing.name,
            category: editing.category,
            description: editing.description ?? "",
            groups: editing.groups,
          }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutate(values)}
        />
      ) : null}

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer le poste"
          message={`Supprimer le poste « ${toDelete.name} » ?`}
          confirmLabel="Supprimer"
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.code)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </>
  );
}
