import { useEffect, useRef, useState } from "react";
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
import { BackButton } from "../../components/BackButton";
import { MemberFormModal } from "./MemberFormModal";
import { MandateTimeline } from "./MandateTimeline";
import { memberDisplayName } from "../../utils/memberName";
import { useMemberView } from "../../components/memberViewContext";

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
    <RequirePermission anyOf={["members.read"]}>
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
  const [confirmAction, setConfirmAction] = useState<"disable" | "delete" | null>(null);
  const [groupToAdd, setGroupToAdd] = useState("");
  const photoInputRef = useRef<HTMLInputElement>(null);
  const formInputRef = useRef<HTMLInputElement>(null);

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
    onSuccess: invalidate,
  });

  const uploadFormMutation = useMutation({
    mutationFn: (file: File) => filesApi.uploadMembershipForm(id as string, file),
    onSuccess: invalidate,
  });

  // Tell the sidebar which account type is on screen so it highlights the matching nav
  // item (person → "Comptes membres", functional → "Comptes fonctionnels").
  const { setViewedAccountType } = useMemberView();
  const viewedAccountType = memberQuery.data?.account_type ?? null;
  useEffect(() => {
    setViewedAccountType(viewedAccountType);
    return () => setViewedAccountType(null);
  }, [viewedAccountType, setViewedAccountType]);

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
  const assignableGroups = (groupsQuery.data?.items ?? []).filter(
    (g) => !member.groups.includes(g.code),
  );

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <BackButton fallback="/members" />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <PermissionGate permission="members.update">
            <button type="button" className="btn" onClick={() => setShowEdit(true)}>
              Modifier
            </button>
          </PermissionGate>
          <PermissionGate permission="members.disable">
            <button
              type="button"
              className="btn"
              disabled={member.status === "disabled"}
              onClick={() => setConfirmAction("disable")}
            >
              Désactiver
            </button>
          </PermissionGate>
          <PermissionGate permission="members.delete">
            <button type="button" className="btn btn-danger" onClick={() => setConfirmAction("delete")}>
              Supprimer
            </button>
          </PermissionGate>
        </div>
      </div>

      <h1
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 10,
          fontSize: 20,
          margin: "0 0 20px",
        }}
      >
        {memberDisplayName(member)}
        {member.is_superadmin ? <SuperadminBadge /> : null}
      </h1>

      <div className="card">
        <div className="card-body">
          <div className="profile-header">
            {hasPermission("members.update") ? (
              <button
                type="button"
                className="avatar-edit"
                onClick={() => photoInputRef.current?.click()}
                disabled={uploadPhotoMutation.isPending}
                title="Modifier la photo de profil"
                aria-label="Modifier la photo de profil"
              >
                {member.profile_picture_url ? (
                  <img className="avatar" src={member.profile_picture_url} alt="" />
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
            ) : member.profile_picture_url ? (
              <img className="avatar" src={member.profile_picture_url} alt="" />
            ) : (
              <div className="avatar" />
            )}
            <div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}>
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

          {!isFunctional ? (
            <div className="detail-grid" style={{ marginTop: 20 }}>
              <div className="detail-item">
                <div className="label">Téléphone</div>
                <div className="value">
                  {member.phone ? (
                    <a href={`tel:${member.phone}`}>{member.phone}</a>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
              <div className="detail-item">
                <div className="label">Date de naissance</div>
                <div className="value">
                  {member.birth_date ? (
                    formatBirthDate(member.birth_date)
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Activité du compte</h2>
        </div>
        <div className="card-body">
          <div className="detail-grid">
            <div className="detail-item">
              <div className="label">Date de création</div>
              <div className="value">
                {formatDateTime(member.created_at) ?? <span className="text-muted">—</span>}
              </div>
            </div>
            <div className="detail-item">
              <div className="label">Dernière connexion</div>
              <div className="value">
                {formatDateTime(member.last_login_at) ?? (
                  <span className="text-muted">Jamais connecté</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {!isFunctional ? (
        <div className="card">
          <div className="card-header">
            <h2>Informations supplémentaires</h2>
          </div>
          <div className="card-body">
            <div className="detail-grid">
              <div className="detail-item">
                <div className="label">Identifiant HubSpot</div>
                <div className="value">
                  {member.hubspot_id ? (
                    <span className="mono">{member.hubspot_id}</span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
              <div className="detail-item">
                <div className="label">Identifiant Slack</div>
                <div className="value">
                  {member.slack_id ? (
                    <span className="mono">{member.slack_id}</span>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </div>
              </div>
            </div>
            <PermissionGate permission="members.update">
              <div className="field-row" style={{ marginTop: 20 }}>
                <div className="field">
                  <label>Bulletin d'adhésion (PDF)</label>
                  <input
                    ref={formInputRef}
                    type="file"
                    accept="application/pdf"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) uploadFormMutation.mutate(file);
                    }}
                  />
                  {member.membership_form_url ? (
                    <p className="help-text">
                      <a href={member.membership_form_url} target="_blank" rel="noreferrer">
                        Voir le document actuel
                      </a>
                    </p>
                  ) : (
                    <p className="help-text">Aucun bulletin transmis.</p>
                  )}
                  {uploadFormMutation.isError ? <ErrorBanner error={uploadFormMutation.error} /> : null}
                </div>
              </div>
            </PermissionGate>
          </div>
        </div>
      ) : null}

      {!isFunctional ? (
        <div className="card">
          <div className="card-header">
            <h2>Historique des mandats</h2>
          </div>
          <div className="card-body">
            <MandateTimeline
              memberId={member.id}
              memberLabel={`${memberDisplayName(member)} (${member.email})`}
              mandates={member.mandates}
            />
          </div>
        </div>
      ) : null}

      <div className="card">
        <div className="card-header">
          <h2>Groupes</h2>
        </div>
        <div className="card-body">
          <div className="chip-list">
            {member.groups.map((code) => (
              <span className="chip" key={code}>
                {code}
                <PermissionGate permission="groups.manage">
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
            {member.groups.length === 0 ? <span className="text-muted">Aucun groupe.</span> : null}
          </div>
          <PermissionGate permission="groups.manage">
            <div className="tag-select-row" style={{ marginTop: 12 }}>
              <select value={groupToAdd} onChange={(e) => setGroupToAdd(e.target.value)}>
                <option value="">Ajouter un groupe…</option>
                {assignableGroups.map((g) => (
                  <option key={g.id} value={g.code}>
                    {g.name} {g.is_system ? "(critique)" : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn"
                disabled={!groupToAdd || assignGroupMutation.isPending}
                onClick={() => assignGroupMutation.mutate(groupToAdd)}
              >
                Ajouter
              </button>
            </div>
          </PermissionGate>
          {assignGroupMutation.isError ? <ErrorBanner error={assignGroupMutation.error} /> : null}
          {removeGroupMutation.isError ? <ErrorBanner error={removeGroupMutation.error} /> : null}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Permissions effectives</h2>
        </div>
        <div className="card-body">
          <PermissionGroups permissions={member.permissions} />
        </div>
      </div>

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
