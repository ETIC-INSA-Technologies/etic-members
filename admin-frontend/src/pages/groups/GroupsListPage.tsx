import { useState } from "react";
import type { MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useGroups } from "../../hooks/useGroups";
import { groupsApi } from "../../api/groups";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { CoreShield, CriticalLock } from "../../components/StatusBadge";
import { CriticalToggleButton } from "../../components/CriticalToggleButton";
import { RowActions } from "../../components/RowActions";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { GroupFormModal } from "./GroupFormModal";
import type { GroupFormValues } from "./GroupFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { Group } from "../../types/api";

export function GroupsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.read"]}>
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

  // The group and its permissions are two separate endpoints, so the form's two halves are
  // submitted one after the other. Granting sequentially means a code the backend rejects
  // surfaces its own error rather than being lost among parallel calls; the group already
  // exists at that point and keeps whatever was granted before the failure.
  const createMutation = useMutation({
    mutationFn: async ({ permissions, ...payload }: GroupFormValues) => {
      const group = await groupsApi.create(payload);
      for (const code of permissions) {
        await groupsApi.assignPermission(group.id, code);
      }
      return group;
    },
    onSuccess: () => {
      setShowCreate(false);
      queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
  });

  // Only a super administrateur may add/remove the "critique" (is_system) tag.
  const criticalMutation = useMutation({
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
      <PageHeader
        title="Groupes"
        subtitle="Groupes de droits et rattachement des membres."
        actions={
          <PermissionGate permission="eticmembers.access.manage">
            <Button variant="primary" onClick={() => setShowCreate(true)}>
              + Créer un groupe
            </Button>
          </PermissionGate>
        }
      />

      {criticalMutation.isError ? <ErrorBanner error={criticalMutation.error} /> : null}

      <div className="card">
        <QueryBoundary query={groupsQuery}>
          {(data) => (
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
                  {data.items.map((g) => (
                    <tr key={g.id} className="clickable-row" onClick={(e) => openGroup(e, g.id)}>
                      <td>
                        {g.name} {g.is_system ? <CriticalLock /> : null}
                        {g.is_core ? <CoreShield /> : null}
                      </td>
                      <td className="mono">{g.code}</td>
                      <td className="text-muted">{g.description || "—"}</td>
                      <RowActions>
                        {isSuperadmin ? (
                          <CriticalToggleButton
                            isCritical={!!g.is_system}
                            busy={criticalMutation.isPending}
                            entityLabel="ce groupe"
                            lockedReason={
                              g.is_core
                                ? "Groupe indispensable à l'application : tag critique inamovible"
                                : undefined
                            }
                            onToggle={() => criticalMutation.mutate(g)}
                          />
                        ) : null}
                        <PermissionGate permission="eticmembers.access.manage">
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={g.is_system || g.is_core}
                            title={
                              g.is_core
                                ? "Groupe indispensable à l'application : suppression impossible"
                                : g.is_system
                                  ? "Groupe critique : suppression bloquée"
                                  : undefined
                            }
                            onClick={() => setToDelete(g)}
                          >
                            Supprimer
                          </Button>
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
