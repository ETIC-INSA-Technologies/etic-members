import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useGroup, useGroupMembers, useGroupPermissions } from "../../hooks/useGroups";
import { groupsApi } from "../../api/groups";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { QueryBoundary } from "../../components/QueryBoundary";
import { CoreShield, CriticalLock, StatusBadge } from "../../components/StatusBadge";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useConfirmableDelete } from "../../hooks/useConfirmableDelete";
import { groupDeleteConflictMessage } from "../../utils/deleteConflict";
import { BackButton } from "../../components/BackButton";
import { GroupFormModal } from "./GroupFormModal";
import type { GroupFormValues } from "./GroupFormModal";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { MouseEvent } from "react";

export function GroupDetailPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.read"]}>
      <GroupDetailPageContent />
    </RequirePermission>
  );
}

function GroupDetailPageContent() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isSuperadmin } = useAuth();

  function openMember(e: MouseEvent<HTMLTableRowElement>, memberId: string) {
    if (!isRowActivation(e)) return;
    navigate(`/members/${memberId}`);
  }

  const groupQuery = useGroup(id);
  const membersQuery = useGroupMembers(groupQuery.data?.code);
  const groupPermissionsQuery = useGroupPermissions(id);

  const [showEdit, setShowEdit] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["groups"] });
    queryClient.invalidateQueries({ queryKey: ["group-permissions", id] });
    queryClient.invalidateQueries({ queryKey: ["group-members", groupQuery.data?.code] });
  };

  // The modal hands back the permissions the group should end up with; the API only knows
  // how to grant and revoke one at a time, so apply the difference with the current set.
  const updateMutation = useMutation({
    mutationFn: async ({ name, description, permissions }: GroupFormValues) => {
      await groupsApi.update(id as string, { name, description });
      const before = new Set(groupPermissionsQuery.data?.items.map((p) => p.code) ?? []);
      const after = new Set(permissions);
      for (const code of after) {
        if (!before.has(code)) await groupsApi.assignPermission(id as string, code);
      }
      for (const code of before) {
        if (!after.has(code)) await groupsApi.removePermission(id as string, code);
      }
    },
    onSuccess: () => {
      setShowEdit(false);
      invalidate();
    },
  });

  const deleteMutation = useConfirmableDelete<string>({
    mutationFn: (groupId, confirm) => groupsApi.remove(groupId, confirm),
    onSuccess: () => {
      // The cascade changed group membership; drop the members caches before leaving.
      queryClient.invalidateQueries({ queryKey: ["members"] });
      navigate("/groups");
    },
  });

  const removePermissionMutation = useMutation({
    mutationFn: (code: string) => groupsApi.removePermission(id as string, code),
    onSuccess: invalidate,
  });

  if (groupQuery.isLoading) {
    return (
      <div className="page">
        <Loading />
      </div>
    );
  }

  if (!groupQuery.data) {
    return (
      <div className="page">
        <div className="alert alert-error">Groupe introuvable.</div>
        <Link className="btn" to="/groups">
          ← Retour
        </Link>
      </div>
    );
  }

  const group = groupQuery.data;
  const currentPermissionCodes = groupPermissionsQuery.data?.items.map((p) => p.code) ?? [];
  // Editing diffs against the group's current permissions: opening the modal before they
  // are known would pre-check nothing, and saving would then revoke every permission.
  const permissionsReady = groupPermissionsQuery.isSuccess;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <BackButton fallback="/groups" />
          <h1 style={{ marginTop: 12 }}>
            {group.name} {group.is_system ? <CriticalLock /> : null}
            {group.is_core ? <CoreShield /> : null}
          </h1>
          <p className="mono">{group.code}</p>
        </div>
        <div className="header-actions">
          <PermissionGate permission="eticmembers.access.manage">
            <Button
              disabled={(group.is_system && !isSuperadmin) || !permissionsReady}
              title={
                group.is_system && !isSuperadmin
                  ? "Groupe critique : modification bloquée"
                  : undefined
              }
              onClick={() => setShowEdit(true)}
            >
              Modifier
            </Button>
          </PermissionGate>
          <PermissionGate permission="eticmembers.access.manage">
            <Button
              variant="danger"
              disabled={group.is_system || group.is_core}
              title={
                group.is_core
                  ? "Groupe indispensable à l'application : suppression impossible"
                  : group.is_system
                    ? "Groupe critique : suppression bloquée"
                    : undefined
              }
              onClick={() => setShowDelete(true)}
            >
              Supprimer
            </Button>
          </PermissionGate>
        </div>
      </div>

      {group.description ? (
        <div className="card">
          <div className="card-body text-muted">{group.description}</div>
        </div>
      ) : null}

      <div className="card">
        <div className="card-header">
          <h2>Permissions du groupe</h2>
        </div>
        <div className="card-body">
          {groupPermissionsQuery.isError ? (
            <div className="alert alert-info">
              Impossible de charger les permissions du groupe (endpoint `GET
              /groups/{"{id}"}/permissions` à confirmer côté backend).
            </div>
          ) : (
            <div className="chip-list">
              {groupPermissionsQuery.data?.items.map((p) => (
                <span className="chip" key={p.code}>
                  {p.code}
                  {/* Le joker du groupe superadministrateur est indétachable (le backend
                      le refuse aussi) : sans lui, plus aucun compte de secours. */}
                  {group.is_core && p.code === "*" ? null : (
                    <PermissionGate permission="eticmembers.access.manage">
                      <button
                        type="button"
                        aria-label={`Retirer ${p.code}`}
                        onClick={() => removePermissionMutation.mutate(p.code)}
                      >
                        ✕
                      </button>
                    </PermissionGate>
                  )}
                </span>
              ))}
              {groupPermissionsQuery.data?.items.length === 0 ? (
                <span className="text-muted">Aucune permission associée.</span>
              ) : null}
            </div>
          )}
          {removePermissionMutation.isError ? <ErrorBanner error={removePermissionMutation.error} /> : null}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Membres du groupe</h2>
        </div>
        <QueryBoundary query={membersQuery}>
          {(data) => (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Nom</th>
                    <th>E-mail</th>
                    <th>Statut</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((m) => (
                    <tr key={m.id} className="clickable-row" onClick={(e) => openMember(e, m.id)}>
                      <td>
                        {m.first_name} {m.last_name}
                      </td>
                      <td>{m.email}</td>
                      <td>
                        <StatusBadge status={m.status} />
                      </td>
                    </tr>
                  ))}
                  {data.items.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="text-muted">
                        Aucun membre dans ce groupe.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}
        </QueryBoundary>
      </div>

      {showEdit ? (
        <GroupFormModal
          mode="edit"
          initial={group}
          initialPermissions={currentPermissionCodes}
          busy={updateMutation.isPending}
          error={updateMutation.error}
          onClose={() => {
            setShowEdit(false);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutate(values)}
        />
      ) : null}

      {showDelete ? (
        <ConfirmDialog
          title="Supprimer le groupe"
          message={
            deleteMutation.conflict
              ? groupDeleteConflictMessage(deleteMutation.conflict, group.name)
              : `Supprimer « ${group.name} » ? Cette action est journalisée.`
          }
          confirmLabel={deleteMutation.conflict ? "Supprimer quand même" : "Confirmer"}
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.confirm(id as string)}
          onCancel={() => {
            setShowDelete(false);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </div>
  );
}
