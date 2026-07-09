import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePositions } from "../../hooks/usePositions";
import { positionsApi } from "../../api/positions";
import { Button } from "../../components/Button";
import { BoardBadge } from "../../components/StatusBadge";
import { RowActions } from "../../components/RowActions";
import { ErrorBanner } from "../../components/ErrorBanner";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useAuth } from "../../auth/AuthContext";
import { usePoles } from "../../hooks/usePoles";
import { toSnakeCode } from "../../utils/slug";
import { positionCategoryLabel } from "../../types/api";
import type { Position } from "../../types/api";
import { PositionFormModal } from "./PositionFormModal";
import type { PositionFormValues } from "./PositionFormModal";

export function PositionsSection() {
  const positionsQuery = usePositions();
  const polesQuery = usePoles();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.settings.manage");

  // Positions carry the pole *code*; show its human label (fall back to the code).
  const poleLabel = (code: string) =>
    polesQuery.data?.items.find((p) => p.code === code)?.name ?? code;

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Position | null>(null);
  const [toDelete, setToDelete] = useState<Position | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["positions"] });

  const createMutation = useMutation({
    mutationFn: (values: PositionFormValues) =>
      positionsApi.create({
        code: toSnakeCode(values.name),
        name: values.name,
        description: values.description || null,
        category: values.category,
        pole: values.pole,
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
        pole: values.pole,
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
      <div className="card-header">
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
                  <th>Pôle</th>
                  <th>Catégorie</th>
                  <th aria-label="Conseil d'administration" />
                  <th>Groupes obligatoires</th>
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
                    <td>
                      {p.name}
                      {p.is_system ? <span className="text-muted"> (système)</span> : null}
                    </td>
                    <td>{poleLabel(p.pole)}</td>
                    <td>{positionCategoryLabel(p.category)}</td>
                    <td>
                      <BoardBadge isBoard={p.is_board} />
                    </td>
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
                      <RowActions>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={p.is_system}
                          onClick={() => setToDelete(p)}
                        >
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
            pole: editing.pole,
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
