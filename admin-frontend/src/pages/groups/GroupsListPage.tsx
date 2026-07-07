import { useState } from "react";
import type { MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useGroups } from "../../hooks/useGroups";
import { groupsApi } from "../../api/groups";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { GroupFormModal } from "./GroupFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { Group } from "../../types/api";

export function GroupsListPage() {
  return (
    <RequirePermission anyOf={["groups.read"]}>
      <GroupsListPageContent />
    </RequirePermission>
  );
}

function GroupsListPageContent() {
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const { isSuperadmin } = useAuth();
  const navigate = useNavigate();
  const [showCreate, setShowCreate] = useState(false);
  const [toDelete, setToDelete] = useState<Group | null>(null);

  function openGroup(e: MouseEvent<HTMLTableRowElement>, id: string) {
    if (!isRowActivation(e)) return;
    navigate(`/groups/${id}`);
  }

  const createMutation = useMutation({
    mutationFn: groupsApi.create,
    onSuccess: () => {
      setShowCreate(false);
      queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
  });

  // Only a super administrateur may add/remove the "critique" (is_system) tag.
  const critiqueMutation = useMutation({
    mutationFn: (g: Group) => groupsApi.update(g.id, { is_system: !g.is_system }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["groups"] }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => groupsApi.remove(id),
    onSuccess: () => {
      setToDelete(null);
      queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
  });

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Groupes</h1>
          <p>Groupes de droits et rattachement des membres.</p>
        </div>
        <PermissionGate permission="groups.manage">
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            + Créer un groupe
          </button>
        </PermissionGate>
      </div>

      {critiqueMutation.isError ? <ErrorBanner error={critiqueMutation.error} /> : null}

      <div className="card">
        {groupsQuery.isLoading ? (
          <Loading />
        ) : groupsQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={groupsQuery.error} />
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>Code</th>
                  <th>Description</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {groupsQuery.data?.items.map((g) => (
                  <tr key={g.id} className="clickable-row" onClick={(e) => openGroup(e, g.id)}>
                    <td>
                      {g.name} {g.is_system ? <span className="badge">critique</span> : null}
                    </td>
                    <td className="mono">{g.code}</td>
                    <td className="text-muted">{g.description || "—"}</td>
                    <td>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        {isSuperadmin ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={critiqueMutation.isPending}
                            onClick={() => critiqueMutation.mutate(g)}
                            title={
                              g.is_system
                                ? "Retirer le tag critique"
                                : "Marquer ce groupe comme critique"
                            }
                          >
                            {g.is_system ? "Retirer critique" : "Marquer critique"}
                          </button>
                        ) : null}
                        <PermissionGate permission="groups.manage">
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={g.is_system}
                            title={g.is_system ? "Groupe critique : suppression bloquée" : undefined}
                            onClick={() => setToDelete(g)}
                          >
                            Supprimer
                          </button>
                        </PermissionGate>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate ? (
        <GroupFormModal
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

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer le groupe"
          message={`Supprimer le groupe "${toDelete.name}" ? Cette action est journalisée.`}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.id)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </div>
  );
}
