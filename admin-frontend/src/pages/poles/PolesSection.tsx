import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePoles } from "../../hooks/usePoles";
import { usePositions } from "../../hooks/usePositions";
import { polesApi } from "../../api/poles";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { PlusIcon } from "../../components/Icons";
import { RowActions } from "../../components/RowActions";
import { QueryBoundary } from "../../components/QueryBoundary";
import { EmptyState } from "../../components/EmptyState";
import { PermissionGate } from "../../components/PermissionGate";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useAuth } from "../../auth/AuthContext";
import { toSnakeCode } from "../../utils/slug";
import type { Pole } from "../../types/api";
import { PoleFormModal } from "./PoleFormModal";
import type { PoleFormValues } from "./PoleFormModal";

export function PolesSection() {
  const polesQuery = usePoles();
  const positionsQuery = usePositions();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.org.manage");

  // Positions per pole: shown in the table, and a pole still holding positions cannot be
  // deleted (the API answers 409), so its delete button is locked up front.
  const positionCountByPole = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of positionsQuery.data?.items ?? []) {
      counts.set(p.pole, (counts.get(p.pole) ?? 0) + 1);
    }
    return counts;
  }, [positionsQuery.data]);

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Pole | null>(null);
  const [toDelete, setToDelete] = useState<Pole | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["poles"] });

  const createMutation = useMutation({
    mutationFn: (values: PoleFormValues) =>
      polesApi.create({ code: toSnakeCode(values.name), name: values.name }),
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
        <PermissionGate permission="eticmembers.org.manage">
          <Button className="btn-icon" variant="primary" onClick={() => setShowCreate(true)}>
            <PlusIcon />
            Ajouter un pôle
          </Button>
        </PermissionGate>
      </div>

      <QueryBoundary query={polesQuery} empty={
          <EmptyState
            title="Aucun pôle défini."
            action={
              <PermissionGate permission="eticmembers.org.manage">
                <Button className="btn-icon" onClick={() => setShowCreate(true)}>
                  <PlusIcon />
                  Ajouter un pôle
                </Button>
              </PermissionGate>
            }
          />
        }
      >
        {(data) => (
          <div className="table-wrap">
            <table className="table-cards">
              <thead>
                <tr>
                  <th>Nom</th>
                  <th className="col-code">Code</th>
                  <th className="col-num">Postes</th>
                  <PermissionGate permission="eticmembers.org.manage">
                    <th className="col-actions" aria-label="Actions" />
                  </PermissionGate>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => {
                  const positionCount = positionCountByPole.get(p.code) ?? 0;
                  return (
                  <tr
                    key={p.id}
                    className={canManage ? "clickable-row" : undefined}
                    onClick={canManage ? () => setEditing(p) : undefined}
                  >
                    <td>{p.name}</td>
                    <td className="mono col-code" data-label="Code">{p.code}</td>
                    <td className="col-num" data-label="Postes">
                      {positionsQuery.data ? positionCount : "—"}
                    </td>
                    <PermissionGate permission="eticmembers.org.manage">
                      <RowActions>
                        <DeleteButton
                          label="ce pôle"
                          disabled={positionCount > 0}
                          lockedReason={
                            positionCount > 0
                              ? "Pôle utilisé par des postes : déplacez ou supprimez-les d'abord"
                              : undefined
                          }
                          onClick={() => setToDelete(p)}
                        />
                      </RowActions>
                    </PermissionGate>
                  </tr>
                  );
                })}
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
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.code)}
          onCancel={() => {
            setToDelete(null);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </>
  );
}
