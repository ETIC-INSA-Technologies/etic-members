import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePoles } from "../../hooks/usePoles";
import { polesApi } from "../../api/poles";
import { Button } from "../../components/Button";
import { RowActions } from "../../components/RowActions";
import { ErrorBanner } from "../../components/ErrorBanner";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useAuth } from "../../auth/AuthContext";
import { PositionsSection } from "./PositionsSection";
import type { Pole } from "../../types/api";

export function PolesPage() {
  return (
    <RequirePermission anyOf={["eticmembers.settings.read", "eticmembers.settings.manage"]}>
      <PolesPageContent />
    </RequirePermission>
  );
}

function PolesPageContent() {
  const polesQuery = usePoles();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.settings.manage");
  const [name, setName] = useState("");
  const [toDelete, setToDelete] = useState<Pole | null>(null);
  const [editing, setEditing] = useState<Pole | null>(null);
  const [editName, setEditName] = useState("");

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["poles"] });

  const createMutation = useMutation({
    mutationFn: (poleName: string) =>
      polesApi.create({ code: poleName.trim().toLowerCase().replace(/\s+/g, "_"), name: poleName.trim() }),
    onSuccess: () => {
      setName("");
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ code, label }: { code: string; label: string }) =>
      polesApi.update(code, { name: label }),
    onSuccess: () => {
      setEditing(null);
      setEditName("");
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

  function startEdit(p: Pole) {
    setEditing(p);
    setEditName(p.name);
  }

  function saveEdit() {
    if (editing && editName.trim()) {
      updateMutation.mutate({ code: editing.code, label: editName.trim() });
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) createMutation.mutate(name);
  }

  return (
    <div className="page">
      <PageHeader
        title="Pôles et postes"
        subtitle="Pôles d'organisation et postes officiels de l'association (fonctions et droits associés)."
      />

      <PermissionGate permission="eticmembers.settings.manage">
        <div className="card">
          <div className="card-body">
            <form onSubmit={handleSubmit} className="tag-select-row">
              <input
                placeholder="Nom du pôle (ex. marketing)"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Button
                type="submit"
                variant="primary"
                disabled={createMutation.isPending || !name.trim()}
              >
                Ajouter
              </Button>
            </form>
            {createMutation.isError ? <ErrorBanner error={createMutation.error} /> : null}
          </div>
        </div>
      </PermissionGate>

      {updateMutation.isError ? (
        <ErrorBanner error={updateMutation.error} />
      ) : null}

      <div className="card">
        <div className="card-header">
          <h2>Pôles</h2>
        </div>
        <QueryBoundary query={polesQuery} empty="Aucun pôle défini.">
          {(data) => (
            <div className="table-wrap">
              <table className="poles-table">
                <thead>
                  <tr>
                    <th>Nom</th>
                    <th>Code</th>
                    <th className="col-actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((p) => (
                    <tr key={p.id}>
                      <td>
                        {editing?.id === p.id ? (
                          <input
                            value={editName}
                            autoFocus
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") saveEdit();
                              if (e.key === "Escape") setEditing(null);
                            }}
                          />
                        ) : canManage ? (
                          <button
                            type="button"
                            className="pole-name-edit"
                            onClick={() => startEdit(p)}
                            title="Cliquer pour modifier le libellé"
                          >
                            {p.name}
                          </button>
                        ) : (
                          p.name
                        )}
                      </td>
                      <td className="mono">{p.code}</td>
                      <RowActions>
                        <PermissionGate permission="eticmembers.settings.manage">
                          {editing?.id === p.id ? (
                            <>
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={updateMutation.isPending || !editName.trim()}
                                onClick={saveEdit}
                              >
                                Enregistrer
                              </Button>
                              <Button size="sm" onClick={() => setEditing(null)}>
                                Annuler
                              </Button>
                            </>
                          ) : (
                            <Button size="sm" variant="danger" onClick={() => setToDelete(p)}>
                              Supprimer
                            </Button>
                          )}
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

      <div className="card">
        <PositionsSection />
      </div>

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer le pôle"
          message={`Supprimer le pôle "${toDelete.name}" ?`}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.code)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </div>
  );
}
