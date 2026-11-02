import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  ConfirmDialog,
  DataTable,
  DataTableCellLink,
  DataTableColumnHeader,
  DetailHeader,
  ErrorBanner,
  PageContainer,
  QueryBoundary,
  RemovableBadge,
  SectionCard,
  TooltipButton,
  createDataTableColumnHelper,
  useDataTable,
} from "@etic-insa/ui";
import { useGroup, useGroupMembers, useGroupPermissions } from "../../hooks/useGroups";
import { groupsApi } from "../../api/groups";
import { DetailUnavailable } from "../../components/DetailUnavailable";
import { CoreShield, CriticalLock, MemberStatusBadge } from "../../components/MemberBadges";
import { RequirePermission } from "../../components/RequirePermission";
import { useConfirmableDeleteAction } from "../../hooks/useConfirmableDelete";
import { groupDeleteConflictMessage, groupDeleteLock } from "../../utils/deleteConflict";
import { GroupFormModal } from "./GroupFormModal";
import type { GroupFormValues } from "./GroupFormModal";
import { useAuth } from "../../auth/AuthContext";
import { memberDisplayName } from "../../utils/memberName";
import type { Member } from "../../types/api";

export function GroupDetailPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <GroupDetailPageContent />
    </RequirePermission>
  );
}

const AUCUN: Member[] = [];
const aide = createDataTableColumnHelper<Member>();
// Liste chargée en entier : tri côté client.
const COLONNES = aide.columns([
  aide.accessor((m) => memberDisplayName(m), {
    id: "name",
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Nom" />,
    meta: { libelle: "Nom" },
    // Un vrai lien : le clic de ligne n'est qu'un raccourci à la souris.
    cell: ({ row }) => (
      <DataTableCellLink href={`/members/${row.original.id}`}>
        {memberDisplayName(row.original)}
      </DataTableCellLink>
    ),
  }),
  aide.accessor("email", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="E-mail" />,
    meta: { libelle: "E-mail" },
  }),
  aide.accessor("status", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Statut" />,
    meta: { libelle: "Statut" },
    cell: ({ row }) => <MemberStatusBadge status={row.original.status} />,
  }),
]);

function GroupDetailPageContent() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isSuperadmin } = useAuth();

  const groupQuery = useGroup(id);
  const membersQuery = useGroupMembers(groupQuery.data?.code);
  const groupPermissionsQuery = useGroupPermissions(id);

  const [showEdit, setShowEdit] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  const membersTable = useDataTable({
    donnees: membersQuery.data?.items ?? AUCUN,
    colonnes: COLONNES,
    idLigne: (m) => m.id,
  });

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

  const deletion = useConfirmableDeleteAction((groupId: string, confirm: boolean) =>
    groupsApi.remove(groupId, confirm),
  );

  const removePermissionMutation = useMutation({
    mutationFn: (code: string) => groupsApi.removePermission(id as string, code),
    onSuccess: invalidate,
  });

  if (!groupQuery.data) {
    return (
      <DetailUnavailable requete={groupQuery} introuvable="Groupe introuvable." retour="/groups" />
    );
  }

  const group = groupQuery.data;
  const currentPermissionCodes = groupPermissionsQuery.data?.items.map((p) => p.code) ?? [];
  // Editing diffs against the group's current permissions: opening the modal before they
  // are known would pre-check nothing, and saving would then revoke every permission.
  const permissionsReady = groupPermissionsQuery.isSuccess;
  const editLock =
    group.is_system && !isSuperadmin ? "Groupe critique : modification bloquée" : undefined;

  return (
    <PageContainer>
      <DetailHeader
        chemin={[{ libelle: "Groupes", href: "/groups" }]}
        titre={group.name}
        badges={
          <>
            {group.is_system ? <CriticalLock /> : null}
            {group.is_core ? <CoreShield /> : null}
          </>
        }
        meta={<span className="font-mono text-xs">{group.code}</span>}
        tailleActions="lg"
        actions={
          <TooltipButton
            variant="outline"
            size="lg"
            verrou={editLock}
            disabled={!permissionsReady}
            onClick={() => setShowEdit(true)}
          >
            Modifier
          </TooltipButton>
        }
        actionsSecondaires={[
          {
            libelle: "Supprimer ce groupe",
            destructif: true,
            verrou: groupDeleteLock(group),
            onChoisir: () => setShowDelete(true),
          },
        ]}
      />

      {group.description ? (
        <p className="-mt-2 max-w-prose text-sm text-muted-foreground">{group.description}</p>
      ) : null}

      <SectionCard titre="Permissions du groupe">
        <div className="flex flex-col gap-3">
          {groupPermissionsQuery.isError ? (
            <Alert variant="info">
              <AlertDescription>
                Impossible de charger les permissions du groupe (endpoint `GET
                /groups/{"{id}"}/permissions` à confirmer côté backend).
              </AlertDescription>
            </Alert>
          ) : groupPermissionsQuery.data?.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune permission associée.</p>
          ) : (
            <ul className="flex flex-wrap gap-2" aria-label="Permissions du groupe">
              {groupPermissionsQuery.data?.items.map((p) => (
                <li key={p.code}>
                  {/* Le joker du groupe superadministrateur est indétachable (le backend
                      le refuse aussi) : sans lui, plus aucun compte de secours. */}
                  {group.is_core && p.code === "*" ? (
                    <RemovableBadge className="font-mono">{p.code}</RemovableBadge>
                  ) : (
                    <RemovableBadge
                      className="font-mono"
                      libelleRetirer={`Retirer ${p.code}`}
                      enCours={
                        removePermissionMutation.isPending &&
                        removePermissionMutation.variables === p.code
                      }
                      // Un retrait à la fois : les autres attendent la fin du premier.
                      onRetirer={() => {
                        if (!removePermissionMutation.isPending)
                          removePermissionMutation.mutate(p.code);
                      }}
                    >
                      {p.code}
                    </RemovableBadge>
                  )}
                </li>
              ))}
            </ul>
          )}
          <ErrorBanner erreur={removePermissionMutation.error} />
        </div>
      </SectionCard>

      <SectionCard titre="Membres du groupe">
        <div className="flex flex-col gap-4">
          <QueryBoundary requete={membersQuery} enAttente={!group.code}>
            {() => (
              <DataTable
                table={membersTable}
                libelle="Membres du groupe"
                vide="Aucun membre dans ce groupe."
                onActiverLigne={(m) => navigate(`/members/${m.id}`)}
              />
            )}
          </QueryBoundary>
        </div>
      </SectionCard>

      {showEdit ? (
        <GroupFormModal
          mode="edit"
          initial={group}
          initialPermissions={currentPermissionCodes}
          onClose={() => {
            setShowEdit(false);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutateAsync(values)}
        />
      ) : null}

      <ConfirmDialog
        ouvert={showDelete}
        onOuvertChange={(ouvert) => {
          setShowDelete(ouvert);
          if (!ouvert) deletion.reset();
        }}
        titre="Supprimer le groupe"
        description={
          deletion.conflict
            ? groupDeleteConflictMessage(deletion.conflict, group.name)
            : `Supprimer « ${group.name} » ? Cette action est journalisée.`
        }
        libelleConfirmer={deletion.conflict ? "Supprimer quand même" : "Confirmer"}
        onConfirmer={async () => {
          if ((await deletion.run(id as string)) === false) return false;
          // The cascade changed group membership; drop the members caches before leaving.
          queryClient.invalidateQueries({ queryKey: ["members"] });
          navigate("/groups");
        }}
      />
    </PageContainer>
  );
}
