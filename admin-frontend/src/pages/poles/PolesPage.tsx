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
  const [name, setName] = useState("");
  const [toDelete, setToDelete] = useState<Pole | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["poles"] });

  const createMutation = useMutation({
    mutationFn: (poleName: string) =>
      polesApi.create({ code: poleName.trim().toLowerCase().replace(/\s+/g, "_"), name: poleName.trim() }),
    onSuccess: () => {
      setName("");
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => polesApi.remove(id),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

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

      <div className="card">
        {polesQuery.isLoading ? (
          <Loading />
        ) : polesQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={polesQuery.error} />
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>Code</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {polesQuery.data?.items.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td className="mono">{p.code}</td>
                    <td>
                      <PermissionGate permission="settings.manage">
                        <button type="button" className="btn btn-sm btn-danger" onClick={() => setToDelete(p)}>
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

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer le pôle"
          message={`Supprimer le pôle "${toDelete.name}" ?`}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.id)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </div>
  );
}
