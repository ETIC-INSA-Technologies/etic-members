import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthContext";
import { useMember } from "../../hooks/useMembers";
import { useGroups } from "../../hooks/useGroups";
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
import { FileUploadButton } from "../../components/FileUploadButton";
import { BackButton } from "../../components/BackButton";
import { AuthImage } from "../../components/AuthImage";
import { SectionCard } from "../../components/SectionCard";
import { DetailItem } from "../../components/DetailItem";
import { MemberFormModal } from "./MemberFormModal";
import { MandateTimeline } from "./MandateTimeline";
import { memberDisplayName } from "../../utils/memberName";

function formatBirthDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" });
}

function formatDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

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
  const groupsQuery = useGroups();
  const { hasPermission } = useAuth();

  const [showEdit, setShowEdit] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"disable" | "delete" | "deletePhoto" | null>(null);
  const [groupToAdd, setGroupToAdd] = useState("");
  const photoInputRef = useRef<HTMLInputElement>(null);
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

  const assignGroupMutation = useMutation({
    mutationFn: (code: string) => membersApi.assignGroup(id as string, code),
    onSuccess: () => {
      setGroupToAdd("");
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
        <Link className="btn" to="/members">
          ← Retour à la liste
        </Link>
      </div>
    );
  }

  const member = memberQuery.data;
  const isFunctional = member.account_type === "functional";
  const inheritedGroups = member.inherited_groups ?? [];
  const inheritedCodes = new Set(inheritedGroups.map((g) => g.code));
  // A group already held (directly or inherited from the current position) can't be added.
  const assignableGroups = (groupsQuery.data?.items ?? []).filter(
    (g) => !member.groups.includes(g.code) && !inheritedCodes.has(g.code),
  );

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <BackButton fallback="/members" />
        </div>
        <div className="header-actions">
          <PermissionGate permission="eticmembers.members.update">
            <Button onClick={() => setShowEdit(true)}>Modifier</Button>
          </PermissionGate>
          <PermissionGate permission="eticmembers.members.disable">
            <Button
              disabled={member.status === "disabled"}
              onClick={() => setConfirmAction("disable")}
            >
              Désactiver
            </Button>
          </PermissionGate>
          <PermissionGate permission="eticmembers.members.delete">
            <Button variant="danger" onClick={() => setConfirmAction("delete")}>
              Supprimer
            </Button>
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
            {hasPermission("eticmembers.members.update") ? (
              <div className="avatar-wrap">
                <button
                  type="button"
                  className="avatar-edit"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={uploadPhotoMutation.isPending}
                  title="Modifier la photo de profil"
                  aria-label="Modifier la photo de profil"
                >
                  {member.profile_picture_url ? (
                    <AuthImage
                      className="avatar"
                      src={`/members/${member.id}/photo`}
                      refreshKey={photoVersion}
                    />
                  ) : (
                    <div className="avatar" />
                  )}
                  <span className="avatar-edit-overlay" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
                    </svg>
                  </span>
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) uploadPhotoMutation.mutate(file);
                      e.target.value = "";
                    }}
                  />
                </button>
                {member.profile_picture_url ? (
                  <button
                    type="button"
                    className="avatar-delete"
                    onClick={() => setConfirmAction("deletePhoto")}
                    disabled={deletePhotoMutation.isPending}
                    title="Supprimer la photo de profil"
                    aria-label="Supprimer la photo de profil"
                  >
                    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 6h18" />
                      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                      <path d="M10 11v6" />
                      <path d="M14 11v6" />
                    </svg>
                  </button>
                ) : null}
              </div>
            ) : member.profile_picture_url ? (
              <AuthImage
                className="avatar"
                src={`/members/${member.id}/photo`}
                refreshKey={photoVersion}
              />
            ) : (
              <div className="avatar" />
            )}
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
              <DetailItem label="Téléphone">
                {member.phone ? <a href={`tel:${member.phone}`}>{member.phone}</a> : null}
              </DetailItem>
              <DetailItem label="Date de naissance">
                {member.birth_date ? formatBirthDate(member.birth_date) : null}
              </DetailItem>
            </div>
          ) : null}
        </div>
      </div>

      <SectionCard title="Activité du compte">
        <div className="detail-grid">
          <DetailItem label="Date de création">{formatDateTime(member.created_at)}</DetailItem>
          <DetailItem label="Dernière connexion">
            {formatDateTime(member.last_login_at) ?? (
              <span className="text-muted">Jamais connecté</span>
            )}
          </DetailItem>
        </div>
      </SectionCard>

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
          <PermissionGate permission="eticmembers.members.update">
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
                  <button type="button" className="link-button" onClick={openMembershipForm}>
                    Voir le document actuel
                  </button>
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
        <div className="chip-list">
          {member.groups.map((code) => (
            <span className="chip" key={code}>
              {code}
              <PermissionGate permission="eticmembers.groups.manage">
                <button
                  type="button"
                  aria-label={`Retirer le groupe ${code}`}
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
              title={`Groupe imposé par le poste « ${g.position_name} » : il ne peut pas être retiré manuellement.`}
            >
              {g.code}
              <span aria-hidden="true" style={{ marginLeft: 6 }}>🔒</span>
            </span>
          ))}
          {member.groups.length === 0 && inheritedGroups.length === 0 ? (
            <span className="text-muted">Aucun groupe.</span>
          ) : null}
        </div>
        <PermissionGate permission="eticmembers.groups.manage">
          <div className="tag-select-row" style={{ marginTop: 12 }}>
            <select value={groupToAdd} onChange={(e) => setGroupToAdd(e.target.value)}>
              <option value="">Ajouter un groupe…</option>
              {assignableGroups.map((g) => (
                <option key={g.id} value={g.code}>
                  {g.name} {g.is_system ? "(critique)" : ""}
                </option>
              ))}
            </select>
            <Button
              disabled={!groupToAdd || assignGroupMutation.isPending}
              onClick={() => assignGroupMutation.mutate(groupToAdd)}
            >
              Ajouter
            </Button>
          </div>
        </PermissionGate>
        {assignGroupMutation.isError ? <ErrorBanner error={assignGroupMutation.error} /> : null}
        {removeGroupMutation.isError ? <ErrorBanner error={removeGroupMutation.error} /> : null}
      </SectionCard>

      <SectionCard title="Permissions effectives">
        <PermissionGroups permissions={member.permissions} />
      </SectionCard>

      <div
        className="mono text-muted"
        style={{ marginTop: 24, textAlign: "center", fontSize: "0.7rem", opacity: 0.6 }}
      >
        google_sub : {member.google_sub}
      </div>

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
              first_name: values.first_name,
              last_name: values.last_name,
              phone: values.phone,
              birth_date: values.birth_date,
              role: values.role,
              status: values.status,
              account_type: values.account_type,
              hubspot_id: values.hubspot_id,
              slack_id: values.slack_id,
            })
          }
        />
      ) : null}

      {confirmAction === "deletePhoto" ? (
        <ConfirmDialog
          title="Supprimer la photo de profil"
          message={`Supprimer la photo de profil de ${memberDisplayName(member)} ?`}
          confirmLabel="Supprimer"
          busy={deletePhotoMutation.isPending}
          onConfirm={() => deletePhotoMutation.mutate()}
          onCancel={() => setConfirmAction(null)}
        />
      ) : null}

      {confirmAction === "disable" ? (
        <ConfirmDialog
          title="Désactiver le membre"
          message={`Désactiver ${memberDisplayName(member)} ? Ce compte perdra l'accès aux applications satellites.`}
          confirmLabel="Désactiver"
          busy={disableMutation.isPending}
          onConfirm={() => disableMutation.mutate()}
          onCancel={() => setConfirmAction(null)}
        />
      ) : null}

      {confirmAction === "delete" ? (
        <ConfirmDialog
          title="Supprimer le membre"
          message="Suppression logique : le statut du membre passera à 'disabled' et son historique sera conservé."
          confirmLabel="Supprimer"
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(undefined, { onSuccess: () => navigate("/members") })}
          onCancel={() => setConfirmAction(null)}
        />
      ) : null}
    </div>
  );
}
