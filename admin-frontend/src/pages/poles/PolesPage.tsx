import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePoles } from "../../hooks/usePoles";
import { polesApi } from "../../api/poles";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useAuth } from "../../auth/AuthContext";
import type { Pole } from "../../types/api";

export function PolesPage() {
  return (
    <RequirePermission anyOf={["settings.read", "settings.manage"]}>
      <PolesPageContent />
    </RequirePermission>
  );
}

function PolesPageContent() {
  const polesQuery = usePoles();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("settings.manage");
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
      <div className="page-header">
        <div>
          <h1>Pôles</h1>
          <p>Liste contrôlée des pôles d'organisation (sans impact sur les permissions).</p>
        </div>
      </div>

      <PermissionGate permission="settings.manage">
        <div className="card">
          <div className="card-body">
            <form onSubmit={handleSubmit} className="tag-select-row">
              <input
                placeholder="Nom du pôle (ex. marketing)"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" disabled={createMutation.isPending || !name.trim()}>
                Ajouter
              </button>
            </form>
            {createMutation.isError ? <ErrorBanner error={createMutation.error} /> : null}
          </div>
        </div>
      </PermissionGate>

      {updateMutation.isError ? (
        <ErrorBanner error={updateMutation.error} />
      ) : null}

      <div className="card">
        {polesQuery.isLoading ? (
          <Loading />
        ) : polesQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={polesQuery.error} />
          </div>
        ) : (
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
                {polesQuery.data?.items.map((p) => (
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
                    <td>
                      <PermissionGate permission="settings.manage">
                        {editing?.id === p.id ? (
                          <div className="tag-select-row">
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              disabled={updateMutation.isPending || !editName.trim()}
                              onClick={saveEdit}
                            >
                              Enregistrer
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setEditing(null)}
                            >
                              Annuler
                            </button>
                          </div>
                        ) : (
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => setToDelete(p)}>
                            Supprimer
                          </button>
                        )}
                      </PermissionGate>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
