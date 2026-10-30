import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthContext";
import { useMember } from "../../hooks/useMembers";
import { membersApi } from "../../api/members";
import { filesApi } from "../../api/files";
import { StatusBadge, SuperadminBadge } from "../../components/StatusBadge";
import { ErrorBanner } from "../../components/ErrorBanner";
import { PermissionGate } from "../../components/PermissionGate";
import { PermissionGroups } from "../../components/PermissionGroups";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Button } from "../../components/Button";
import { ArrowLeftIcon, CloseIcon, FileIcon, LockIcon, PlusIcon } from "../../components/Icons";
import { FileUploadButton } from "../../components/FileUploadButton";
import { DetailHeader } from "../../components/DetailHeader";
import { AvatarEditor } from "../../components/AvatarEditor";
import { SectionCard } from "../../components/SectionCard";
import { DetailItem } from "../../components/DetailItem";
import { MemberFormModal } from "./MemberFormModal";
import { MemberGroupsModal } from "./MemberGroupsModal";
import { MandateTimeline } from "./MandateTimeline";
import { GENDER_LABELS } from "../../types/api";
import { memberDisplayName, memberInitials } from "../../utils/memberName";
import { useMandateYears } from "../../hooks/useMandate";
import { getCurrentMandateYear } from "../../utils/mandateYear";
import { formatDate, formatDateTimeLong } from "../../utils/date";
import { formatPhoneDisplay } from "../../utils/phone";
import { SkeletonPage } from "../../components/Skeleton";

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
  // Le poste en cours affiché sous le nom suit l'année de mandat calculée par le serveur,
  // comme la frise (`MandateTimeline`) — même clé de cache, donc pas de requête en plus.
  const currentMandateYear = useMandateYears().data?.current ?? getCurrentMandateYear();

  const [showEdit, setShowEdit] = useState(false);
  const [showGroups, setShowGroups] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    "disable" | "activate" | "delete" | "deletePhoto" | null
  >(null);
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

  // Pas d'endpoint dédié : la réactivation est un changement de statut, que la modification
  // sait faire (elle efface aussi la date de désactivation).
  const activateMutation = useMutation({
    mutationFn: () => membersApi.update(id as string, { status: "active" }),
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
        <SkeletonPage />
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

  const canManage = hasPermission("eticmembers.members.manage");
  const displayName = memberDisplayName(member);
  // Un compte fonctionnel porte un rôle saisi ; une personne, le(s) poste(s) qu'elle occupe
  // cette année (un seul par année de mandat, cf. MandateTimeline).
  const roleLabel = isFunctional
    ? (member.role ?? "")
    : member.mandates
        .filter((m) => m.mandate_year === currentMandateYear)
        .map((m) => m.position)
        .join(", ");

  return (
    <div className="page">
      <DetailHeader
        parent={
          isFunctional
            ? { label: "Comptes fonctionnels", to: "/functional-accounts" }
            : { label: "Comptes membres", to: "/members" }
        }
        title={displayName}
        badges={member.is_superadmin ? <SuperadminBadge /> : null}
        // La carte d'identité, juste dessous, redit déjà le nom.
        compact
        actions={
          canManage ? (
            <>
              <Button onClick={() => setShowEdit(true)}>Modifier</Button>
              {member.status === "disabled" ? (
                <Button onClick={() => setConfirmAction("activate")}>Activer</Button>
              ) : (
                <Button onClick={() => setConfirmAction("disable")}>Désactiver</Button>
              )}
            </>
          ) : null
        }
        overflow={
          canManage
            ? [{ label: "Supprimer ce membre", danger: true, onSelect: () => setConfirmAction("delete") }]
            : []
        }
      />

      <div className="detail-layout">
        {/* Colonne de gauche : tout ce qui décrit la personne, dans une seule carte dont les
            filets séparent les groupes d'informations — trois cartes empilées donnaient à lire
            trois objets là où il n'y en a qu'un. */}
        <div>
          <div className="card">
            <div className="card-body">
              <div className="identity-head">
                <AvatarEditor
                  src={member.profile_picture_url ? `/members/${member.id}/photo` : null}
                  initials={memberInitials(member)}
                  refreshKey={photoVersion}
                  canEdit={canManage}
                  uploading={uploadPhotoMutation.isPending}
                  deleting={deletePhotoMutation.isPending}
                  onSelect={(file) => uploadPhotoMutation.mutate(file)}
                  onDelete={() => setConfirmAction("deletePhoto")}
                  editLabel="Modifier la photo de profil"
                  deleteLabel="Supprimer la photo de profil"
                />
                <div className="identity-name">
                  <strong>{displayName}</strong>
                  {/* Omis quand il redit le nom : un compte fonctionnel est justement
                      nommé par son rôle. */}
                  {roleLabel && roleLabel !== displayName ? <span>{roleLabel}</span> : null}
                  {/* Sans prénom ni nom, `memberDisplayName` retombe sur l'e-mail : ne pas
                      l'afficher deux fois. */}
                  {displayName === member.email ? null : (
                    <span className="identity-email">{member.email}</span>
                  )}
                  <div className="identity-status">
                    <StatusBadge status={member.status} />
                  </div>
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

              {/* L'état civil ne concerne que les personnes : pour un compte fonctionnel, ce
                  groupe disparaît au lieu de poser un filet sur une seule ligne. */}
              {!isFunctional ? (
                <div className="detail-list">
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

              <div className="detail-list">
                <DetailItem label="Adresse e-mail">
                  {member.email_verified ? "Vérifiée" : "Non vérifiée"}
                </DetailItem>
                <DetailItem label="Date de création">{formatDateTimeLong(member.created_at)}</DetailItem>
                <DetailItem label="Dernière connexion">
                  {member.last_login_at ? (
                    formatDateTimeLong(member.last_login_at)
                  ) : (
                    <span className="text-muted">Jamais connecté</span>
                  )}
                </DetailItem>
                {/* Identifiants techniques : affichés seulement s'ils existent, sinon ils
                    allongent la carte pour ne rien dire. */}
                {member.hubspot_id ? (
                  <DetailItem label="Identifiant HubSpot">
                    <span className="mono">{member.hubspot_id}</span>
                  </DetailItem>
                ) : null}
                {member.slack_id ? (
                  <DetailItem label="Identifiant Slack">
                    <span className="mono">{member.slack_id}</span>
                  </DetailItem>
                ) : null}
              </div>

              {!isFunctional ? (
                <PermissionGate permission="eticmembers.members.manage">
                  <div className="detail-list">
                    <DetailItem label="Bulletin d'adhésion (PDF)">
                      <div className="file-upload-row">
                        <FileUploadButton
                          accept="application/pdf"
                          busy={uploadFormMutation.isPending}
                          onSelect={(file) => uploadFormMutation.mutate(file)}
                        >
                          {member.membership_form_url ? "Remplacer le document" : "Transmettre un document"}
                        </FileUploadButton>
                        {member.membership_form_url ? (
                          // Deux actions côte à côte : elles se lisent comme une paire, pas comme
                          // un bouton flanqué d'un lien de prose.
                          <Button className="btn-icon" onClick={openMembershipForm}>
                            <FileIcon size={14} />
                            Voir le document actuel
                          </Button>
                        ) : (
                          <span className="text-muted">Aucun bulletin transmis.</span>
                        )}
                      </div>
                      {uploadFormMutation.isError ? (
                        <ErrorBanner error={uploadFormMutation.error} />
                      ) : null}
                    </DetailItem>
                  </div>
                </PermissionGate>
              ) : null}
            </div>
          </div>
        </div>

        {/* Colonne de droite : ce à quoi le membre est rattaché. Groupes et permissions sont
            deux moitiés d'une même question — les droits découlent des groupes — donc une
            seule carte à deux sous-parties plutôt que deux cartes qui se suivent. */}
        <div>
          {!isFunctional ? (
            <MandateTimeline
              memberId={member.id}
              memberLabel={`${displayName} (${member.email})`}
              mandates={member.mandates}
            />
          ) : null}

          <SectionCard title="Accès">
            <div className="subsection">
              <div className="subsection-header">
                <h3>Groupes</h3>
                <PermissionGate permission="eticmembers.access.manage">
                  <Button className="btn-icon" size="sm" onClick={() => setShowGroups(true)}>
                    <PlusIcon />
                    Ajouter des groupes
                  </Button>
                </PermissionGate>
              </div>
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
                        <CloseIcon size={12} />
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
            </div>

            <div className="subsection">
              <div className="subsection-header">
                <h3>Permissions effectives</h3>
              </div>
              <PermissionGroups permissions={member.permissions} />
            </div>
          </SectionCard>

          {/* Common to both account types. Read-only card: hidden when empty (a note is
              added/edited through the modal, not here). */}
          {member.notes ? (
            <SectionCard title="Notes">
              <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{member.notes}</p>
            </SectionCard>
          ) : null}
        </div>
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
          message={`Supprimer la photo de profil de ${displayName} ?`}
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
          message={`Désactiver ${displayName} ? Ce compte perdra l'accès aux applications satellites.`}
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

      {confirmAction === "activate" ? (
        <ConfirmDialog
          title="Activer le membre"
          message={`Activer ${displayName} ? Ce compte retrouvera l'accès aux applications satellites.`}
          confirmLabel="Activer"
          error={activateMutation.error}
          busy={activateMutation.isPending}
          onConfirm={() => activateMutation.mutate()}
          onCancel={() => {
            setConfirmAction(null);
            activateMutation.reset();
          }}
        />
      ) : null}

      {confirmAction === "delete" ? (
        <ConfirmDialog
          title="Supprimer le membre"
          message={
            <>
              Supprimer définitivement {displayName} ?<br />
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
