import { useState } from "react";
import type { MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useGroups } from "../../hooks/useGroups";
import { groupsApi } from "../../api/groups";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { PlusIcon } from "../../components/Icons";
import { ErrorBanner } from "../../components/ErrorBanner";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { CoreShield, CriticalLock } from "../../components/StatusBadge";
import { CriticalToggleButton } from "../../components/CriticalToggleButton";
import { RowActions } from "../../components/RowActions";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useConfirmableDelete } from "../../hooks/useConfirmableDelete";
import { useCriticalToggle } from "../../hooks/useCriticalToggle";
import { groupDeleteConflictMessage } from "../../utils/deleteConflict";
import { GroupFormModal } from "./GroupFormModal";
import type { GroupFormValues } from "./GroupFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { Group } from "../../types/api";

export function GroupsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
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
  const criticalMutation = useCriticalToggle<Group>({
    queryKey: ["groups"],
    mutationFn: (g, isCritical) => groupsApi.update(g.id, { is_system: isCritical }),
  });

  const deleteMutation = useConfirmableDelete<Group>({
    mutationFn: (group, confirm) => groupsApi.remove(group.id, confirm),
    onSuccess: () => {
      setToDelete(null);
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      // Members list and detail both cache group membership, which the cascade changed.
      queryClient.invalidateQueries({ queryKey: ["members"] });
    },
  });

  function closeDelete() {
    setToDelete(null);
    deleteMutation.reset();
  }

  return (
    <div className="page">
      <PageHeader
        title="Groupes"
        actions={
          <Button className="btn-icon" variant="primary" onClick={() => setShowCreate(true)}>
            <PlusIcon />
            Créer un groupe
          </Button>
        }
      />

      {criticalMutation.isError ? <ErrorBanner error={criticalMutation.error} /> : null}

      <div className="card">
        <QueryBoundary query={groupsQuery}>
          {(data) => (
            <div className="table-wrap">
              <table className="table-cards">
                <thead>
                  <tr>
                    <th>Nom</th>
                    <th className="col-code">Code</th>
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
                      <td className="mono col-code" data-label="Code">{g.code}</td>
                      <td
                        className="text-muted col-description"
                        data-label="Description"
                        title={g.description || undefined}
                      >
                        {g.description || "—"}
                      </td>
                      <RowActions>
                        {isSuperadmin ? (
                          <CriticalToggleButton
                            isCritical={!!g.is_system}
                            busy={
                              criticalMutation.isPending && criticalMutation.variables?.id === g.id
                            }
                            entityLabel="ce groupe"
                            lockedReason={
                              g.is_core
                                ? "Groupe indispensable à l'application : tag critique inamovible"
                                : undefined
                            }
                            onToggle={() => criticalMutation.mutate(g)}
                          />
                        ) : null}
                        <DeleteButton
                          label="ce groupe"
                          disabled={g.is_system || g.is_core}
                          lockedReason={
                            g.is_core
                              ? "Groupe indispensable à l'application : suppression impossible"
                              : g.is_system
                                ? "Groupe critique : suppression bloquée"
                                : undefined
                          }
                          onClick={() => setToDelete(g)}
                        />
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
          message={
            deleteMutation.conflict
              ? groupDeleteConflictMessage(deleteMutation.conflict, toDelete.name)
              : `Supprimer le groupe « ${toDelete.name} » ? Cette action est journalisée.`
          }
          confirmLabel={deleteMutation.conflict ? "Supprimer quand même" : "Confirmer"}
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.confirm(toDelete)}
          onCancel={closeDelete}
        />
      ) : null}
    </div>
  );
}
