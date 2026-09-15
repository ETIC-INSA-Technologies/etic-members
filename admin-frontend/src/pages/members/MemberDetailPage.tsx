import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthContext";
import { useMember } from "../../hooks/useMembers";
import { membersApi } from "../../api/members";
import { filesApi } from "../../api/files";
import { StatusBadge, BoolBadge, AccountTypeBadge, SuperadminBadge } from "../../components/StatusBadge";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { PermissionGate } from "../../components/PermissionGate";
import { PermissionGroups } from "../../components/PermissionGroups";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { ArrowLeftIcon, FileIcon, LockIcon, PlusIcon } from "../../components/Icons";
import { FileUploadButton } from "../../components/FileUploadButton";
import { BackButton } from "../../components/BackButton";
import { AvatarEditor } from "../../components/AvatarEditor";
import { SectionCard } from "../../components/SectionCard";
import { DetailItem } from "../../components/DetailItem";
import { MemberFormModal } from "./MemberFormModal";
import { MemberGroupsModal } from "./MemberGroupsModal";
import { MandateTimeline } from "./MandateTimeline";
import { GENDER_LABELS } from "../../types/api";
import { memberDisplayName, memberInitials } from "../../utils/memberName";
import { formatDate, formatDateTimeLong } from "../../utils/date";
import { isBootstrapSub } from "../../utils/googleSub";
import { formatPhoneDisplay } from "../../utils/phone";

export function MemberDetailPage() {
  return (
    <RequirePermission anyOf={["eticmembers.members.read"]}>
      <MemberDetailPageContent />
    </RequirePermission>
  );
}

function MemberDetailPageContent() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const memberQuery = useMember(id);
  const { hasPermission } = useAuth();

  const [showEdit, setShowEdit] = useState(false);
  const [showGroups, setShowGroups] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"disable" | "delete" | "deletePhoto" | null>(null);
  // Bumped after each photo upload to force AuthImage to re-fetch (the URL is stable).
  const [photoVersion, setPhotoVersion] = useState(0);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["member", id] });
    queryClient.invalidateQueries({ queryKey: ["members"] });
  };

  const updateMutation = useMutation({
    mutationFn: (values: Parameters<typeof membersApi.update>[1]) =>
      membersApi.update(id as string, values),
    onSuccess: () => {
      setShowEdit(false);
      invalidate();
    },
  });

  const disableMutation = useMutation({
    mutationFn: () => membersApi.disable(id as string),
    onSuccess: () => {
      setConfirmAction(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => membersApi.remove(id as string),
    onSuccess: () => {
      setConfirmAction(null);
      invalidate();
    },
  });

  // The modal hands back the groups the member should end up with; the API grants and revokes
  // one at a time, so apply the difference. Inherited groups are never in either set — they
  // come from the position, and the modal keeps their boxes locked.
  const saveGroupsMutation = useMutation({
    mutationFn: async (codes: string[]) => {
      const before = new Set(memberQuery.data?.groups ?? []);
      const after = new Set(codes);
      for (const code of after) {
        if (!before.has(code)) await membersApi.assignGroup(id as string, code);
      }
      for (const code of before) {
        if (!after.has(code)) await membersApi.removeGroup(id as string, code);
      }
    },
    onSuccess: () => {
      setShowGroups(false);
      invalidate();
    },
  });

  const removeGroupMutation = useMutation({
    mutationFn: (code: string) => membersApi.removeGroup(id as string, code),
    onSuccess: invalidate,
  });

  const uploadPhotoMutation = useMutation({
    mutationFn: (file: File) => filesApi.uploadPhoto(id as string, file),
    onSuccess: () => {
      setPhotoVersion((v) => v + 1);
      invalidate();
    },
  });

  const deletePhotoMutation = useMutation({
    mutationFn: () => filesApi.deletePhoto(id as string),
    onSuccess: () => {
      setConfirmAction(null);
      invalidate();
    },
  });

  const uploadFormMutation = useMutation({
    mutationFn: (file: File) => filesApi.uploadMembershipForm(id as string, file),
    onSuccess: invalidate,
  });

  // Open the (auth-protected) membership-form PDF. A plain link would 401 in the new
  // tab, so open a blank tab synchronously (during the click) then point it at the
  // authenticated blob once fetched.
  async function openMembershipForm() {
    const win = window.open("", "_blank", "noopener");
    try {
      const blob = await filesApi.fetchMembershipForm(id as string);
      const url = URL.createObjectURL(blob);
      if (win) win.location.href = url;
      else window.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      win?.close();
    }
  }

  if (memberQuery.isLoading) {
    return (
      <div className="page">
        <Loading />
      </div>
    );
  }

  if (memberQuery.isError || !memberQuery.data) {
    return (
      <div className="page">
        <ErrorBanner error={memberQuery.error ?? new Error("Membre introuvable.")} />
        <Link className="btn btn-icon" to="/members">
          <ArrowLeftIcon size={14} />
          Retour à la liste
        </Link>
      </div>
    );
  }

  const member = memberQuery.data;
  const isFunctional = member.account_type === "functional";
  const inheritedGroups = member.inherited_groups ?? [];
  // A group both assigned directly and imposed by a current position shows a single,
  // locked chip (the groups modal likewise keeps it checked and disabled): the direct
  // edge only becomes removable once no current position imposes the group. The direct
  // assignment itself is kept — it is what makes the group survive the end of the mandate.
  const inheritedCodes = new Set(inheritedGroups.map((g) => g.code));
  const directGroups = member.groups.filter((code) => !inheritedCodes.has(code));

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <BackButton fallback="/members" />
        </div>
        <div className="header-actions">
          <PermissionGate permission="eticmembers.members.manage">
            <Button onClick={() => setShowEdit(true)}>Modifier</Button>
          </PermissionGate>
          <PermissionGate permission="eticmembers.members.manage">
            <Button
              disabled={member.status === "disabled"}
              onClick={() => setConfirmAction("disable")}
            >
              Désactiver
            </Button>
          </PermissionGate>
          <PermissionGate permission="eticmembers.members.manage">
            <DeleteButton
              size="md"
              withLabel
              label="ce membre"
              onClick={() => setConfirmAction("delete")}
            />
          </PermissionGate>
        </div>
      </div>

      <h1 className="detail-title">
        {memberDisplayName(member)}
        {member.is_superadmin ? <SuperadminBadge /> : null}
      </h1>

      <div className="card">
        <div className="card-body">
          <div className="profile-header">
            <AvatarEditor
              src={member.profile_picture_url ? `/members/${member.id}/photo` : null}
              initials={memberInitials(member)}
              refreshKey={photoVersion}
              canEdit={hasPermission("eticmembers.members.manage")}
              uploading={uploadPhotoMutation.isPending}
              deleting={deletePhotoMutation.isPending}
              onSelect={(file) => uploadPhotoMutation.mutate(file)}
              onDelete={() => setConfirmAction("deletePhoto")}
              editLabel="Modifier la photo de profil"
              deleteLabel="Supprimer la photo de profil"
            />
            <div>
              <div className="inline-badges" style={{ marginBottom: 4 }}>
                <AccountTypeBadge accountType={member.account_type} />
                <StatusBadge status={member.status} />
                <BoolBadge value={member.email_verified} trueLabel="E-mail vérifié" falseLabel="E-mail non vérifié" />
              </div>
              <div className="text-muted">{member.email}</div>
              {isFunctional ? (
                <div style={{ marginTop: 4 }}>Rôle : {member.role || "—"}</div>
              ) : null}
            </div>
          </div>

          {uploadPhotoMutation.isError ? (
            <div style={{ marginTop: 12 }}>
              <ErrorBanner error={uploadPhotoMutation.error} />
            </div>
          ) : null}

          {deletePhotoMutation.isError ? (
            <div style={{ marginTop: 12 }}>
              <ErrorBanner error={deletePhotoMutation.error} />
            </div>
          ) : null}

          {!isFunctional ? (
            <div className="detail-grid" style={{ marginTop: 20 }}>
              <DetailItem label="Civilité">
                {member.gender ? GENDER_LABELS[member.gender] : null}
              </DetailItem>
              <DetailItem label="Téléphone">
                {member.phone ? (
                  <a href={`tel:${member.phone}`}>{formatPhoneDisplay(member.phone)}</a>
                ) : null}
              </DetailItem>
              <DetailItem label="Date de naissance">
                {member.birth_date ? formatDate(member.birth_date) : null}
              </DetailItem>
            </div>
          ) : null}
        </div>
      </div>

      <SectionCard title="Activité du compte">
        <div className="detail-grid">
          <DetailItem label="Date de création">{formatDateTimeLong(member.created_at)}</DetailItem>
          <DetailItem label="Dernière connexion">
            {member.last_login_at ? (
              formatDateTimeLong(member.last_login_at)
            ) : (
              <span className="text-muted">Jamais connecté</span>
            )}
          </DetailItem>
        </div>
      </SectionCard>

      {/* Common to both account types, unlike "Informations supplémentaires" below. Read-only
          card: hidden when empty (a note is added/edited through the modal, not here). */}
      {member.notes ? (
        <SectionCard title="Notes">
          <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{member.notes}</p>
        </SectionCard>
      ) : null}

      {!isFunctional ? (
        <SectionCard title="Informations supplémentaires">
          <div className="detail-grid">
            <DetailItem label="Identifiant HubSpot">
              {member.hubspot_id ? <span className="mono">{member.hubspot_id}</span> : null}
            </DetailItem>
            <DetailItem label="Identifiant Slack">
              {member.slack_id ? <span className="mono">{member.slack_id}</span> : null}
            </DetailItem>
          </div>
          <PermissionGate permission="eticmembers.members.manage">
            <div className="field" style={{ marginTop: 20 }}>
              <label>Bulletin d'adhésion (PDF)</label>
              <div className="file-upload-row">
                <FileUploadButton
                  accept="application/pdf"
                  busy={uploadFormMutation.isPending}
                  onSelect={(file) => uploadFormMutation.mutate(file)}
                >
                  {member.membership_form_url ? "Remplacer le document" : "Transmettre un document"}
                </FileUploadButton>
                {member.membership_form_url ? (
                  // Deux actions côte à côte : elles se lisent comme une paire, pas comme un
                  // bouton flanqué d'un lien de prose.
                  <Button className="btn-icon" onClick={openMembershipForm}>
                    <FileIcon size={14} />
                    Voir le document actuel
                  </Button>
                ) : (
                  <span className="text-muted">Aucun bulletin transmis.</span>
                )}
              </div>
              {uploadFormMutation.isError ? <ErrorBanner error={uploadFormMutation.error} /> : null}
            </div>
          </PermissionGate>
        </SectionCard>
      ) : null}

      {!isFunctional ? (
        <SectionCard title="Historique des mandats">
          <MandateTimeline
            memberId={member.id}
            memberLabel={`${memberDisplayName(member)} (${member.email})`}
            mandates={member.mandates}
          />
        </SectionCard>
      ) : null}

      <SectionCard title="Groupes">
        <PermissionGate permission="eticmembers.access.manage">
          <div style={{ marginBottom: 12 }}>
            <Button className="btn-icon" size="sm" onClick={() => setShowGroups(true)}>
              <PlusIcon />
              Ajouter des groupes
            </Button>
          </div>
        </PermissionGate>
        <div className="chip-list">
          {directGroups.map((code) => (
            <span className="chip" key={code}>
              {member.group_names[code] ?? code}
              <PermissionGate permission="eticmembers.access.manage">
                <button
                  type="button"
                  aria-label={`Retirer le groupe ${member.group_names[code] ?? code}`}
                  onClick={() => removeGroupMutation.mutate(code)}
                >
                  ✕
                </button>
              </PermissionGate>
            </span>
          ))}
          {inheritedGroups.map((g) => (
            <span
              className="chip chip-inherited"
              key={`inherited-${g.code}`}
              title={
                member.groups.includes(g.code)
                  ? `Groupe imposé par le poste « ${g.position_name} » et également assigné ` +
                    "directement : il ne pourra être retiré qu'une fois le poste terminé."
                  : `Groupe imposé par le poste « ${g.position_name} » : il ne peut pas être retiré manuellement.`
              }
            >
              {g.name}
              <span className="chip-lock" aria-hidden="true">
                <LockIcon />
              </span>
            </span>
          ))}
          {directGroups.length === 0 && inheritedGroups.length === 0 ? (
            <span className="text-muted">Aucun groupe.</span>
          ) : null}
        </div>
        {removeGroupMutation.isError ? <ErrorBanner error={removeGroupMutation.error} /> : null}
      </SectionCard>

      <SectionCard title="Permissions effectives">
        <PermissionGroups permissions={member.permissions} />
      </SectionCard>

      <div className="page-footnote">
        {isBootstrapSub(member.google_sub) ? (
          "Compte Google non lié"
        ) : (
          <span className="mono">google_sub : {member.google_sub}</span>
        )}
      </div>

      {showGroups ? (
        <MemberGroupsModal
          initialGroups={member.groups}
          inheritedGroups={inheritedGroups}
          busy={saveGroupsMutation.isPending}
          error={saveGroupsMutation.error}
          onClose={() => {
            setShowGroups(false);
            saveGroupsMutation.reset();
          }}
          onSubmit={(codes) => saveGroupsMutation.mutate(codes)}
        />
      ) : null}

      {showEdit ? (
        <MemberFormModal
          mode="edit"
          initial={member}
          busy={updateMutation.isPending}
          error={updateMutation.error}
          onClose={() => {
            setShowEdit(false);
            updateMutation.reset();
          }}
          onSubmit={(values) =>
            updateMutation.mutate({
              email: values.email,
              gender: values.gender,
              first_name: values.first_name,
              last_name: values.last_name,
              phone: values.phone,
              birth_date: values.birth_date,
              role: values.role,
              status: values.status,
              account_type: values.account_type,
              hubspot_id: values.hubspot_id,
              slack_id: values.slack_id,
              notes: values.notes,
            })
          }
        />
      ) : null}

      {confirmAction === "deletePhoto" ? (
        <ConfirmDialog
          title="Supprimer la photo de profil"
          message={`Supprimer la photo de profil de ${memberDisplayName(member)} ?`}
          confirmLabel="Supprimer"
          error={deletePhotoMutation.error}
          busy={deletePhotoMutation.isPending}
          onConfirm={() => deletePhotoMutation.mutate()}
          onCancel={() => {
            setConfirmAction(null);
            deletePhotoMutation.reset();
          }}
        />
      ) : null}

      {confirmAction === "disable" ? (
        <ConfirmDialog
          title="Désactiver le membre"
          message={`Désactiver ${memberDisplayName(member)} ? Ce compte perdra l'accès aux applications satellites.`}
          confirmLabel="Désactiver"
          error={disableMutation.error}
          busy={disableMutation.isPending}
          onConfirm={() => disableMutation.mutate()}
          onCancel={() => {
            setConfirmAction(null);
            disableMutation.reset();
          }}
        />
      ) : null}

      {confirmAction === "delete" ? (
        <ConfirmDialog
          title="Supprimer le membre"
          message={
            <>
              Supprimer définitivement {memberDisplayName(member)} ?<br />
              Cette action est irréversible : le membre et son historique (mandats, groupes,
              codes de connexion) seront supprimés de la base de données.
            </>
          }
          confirmLabel="Supprimer"
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(undefined, { onSuccess: () => navigate("/members") })}
          onCancel={() => {
            setConfirmAction(null);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </div>
  );
}
