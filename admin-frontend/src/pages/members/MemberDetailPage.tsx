import { useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  DetailHeader,
  DetailItem,
  DetailList,
  ErrorBanner,
  ExplainedBadge,
  FileUploadButton,
  PageContainer,
  RemovableBadge,
  SectionCard,
  TooltipButton,
  formaterDate,
  formaterDateHeureLongue,
  formaterTelephone,
} from "@etic-insa/ui";
import { FileTextIcon, LockIcon, PlusIcon } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { useMember } from "../../hooks/useMembers";
import { membersApi } from "../../api/members";
import { filesApi } from "../../api/files";
import { DetailUnavailable } from "../../components/DetailUnavailable";
import { MemberStatusBadge, SuperadminBadge } from "../../components/MemberBadges";
import { PermissionGate } from "../../components/PermissionGate";
import { PermissionGroups } from "../../components/PermissionGroups";
import { RequirePermission } from "../../components/RequirePermission";
import { AvatarEditor } from "../../components/AvatarEditor";
import { MemberFormModal } from "./MemberFormModal";
import { MemberGroupsModal } from "./MemberGroupsModal";
import { MandateTimeline } from "./MandateTimeline";
import { GENDER_LABELS, MEMBER_STATUS_LABELS } from "../../types/api";
import type { InheritedGroup } from "../../types/api";
import { memberDisplayName, memberInitials } from "../../utils/memberName";
import { useMandateYears } from "../../hooks/useMandate";
import { getCurrentMandateYear } from "../../utils/mandateYear";
import { selfLock } from "../../utils/ownAccount";

export function MemberDetailPage() {
  return (
    <RequirePermission anyOf={["eticmembers.members.read"]}>
      <MemberDetailPageContent />
    </RequirePermission>
  );
}

type ConfirmAction = "disable" | "activate" | "delete" | "deletePhoto" | "cancelScheduled";

/** Titre discret d'une sous-partie de carte (les groupes, puis les droits qui en découlent). */
function SubsectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </div>
  );
}

/** Groupe imposé par un poste : verrouillé, et l'infobulle dit pourquoi. */
function InheritedGroupBadge({ group, alsoDirect }: { group: InheritedGroup; alsoDirect: boolean }) {
  const explication = alsoDirect
    ? `Groupe imposé par le poste « ${group.position_name} » et également assigné ` +
      "directement : il ne pourra être retiré qu'une fois le poste terminé."
    : `Groupe imposé par le poste « ${group.position_name} » : il ne peut pas être retiré manuellement.`;
  return (
    <ExplainedBadge explication={explication}>
      <Badge variant="outline" size="lg">
        {group.name}
        <LockIcon className="text-muted-foreground" aria-hidden />
      </Badge>
    </ExplainedBadge>
  );
}

function MemberDetailPageContent() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const memberQuery = useMember(id);
  const { me, hasPermission, photoVersion, bumpPhotoVersion } = useAuth();
  // Le poste en cours affiché sous le nom suit l'année de mandat calculée par le serveur,
  // comme la frise (`MandateTimeline`) — même clé de cache, donc pas de requête en plus.
  const currentMandateYear = useMandateYears().data?.current ?? getCurrentMandateYear();

  const [showEdit, setShowEdit] = useState(false);
  const [showGroups, setShowGroups] = useState(false);
  // Figée au clic : l'annulation réussie recharge la fiche, sans statut programmé, pendant
  // que le dialogue se ferme encore.
  const [cancelScheduledText, setCancelScheduledText] = useState("");
  // L'action reste connue pendant l'animation de fermeture : le dialogue ne change pas de texte
  // en disparaissant.
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const askConfirm = (action: ConfirmAction) => {
    setConfirmAction(action);
    setConfirmOpen(true);
  };
  // La photo de sa propre fiche est aussi celle du menu du compte : la version est partagée.
  const bumpIfOwn = () => {
    if (me?.member_id === id) bumpPhotoVersion();
  };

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
    onSuccess: invalidate,
  });

  // Pas d'endpoint dédié : la réactivation est un changement de statut, que la modification
  // sait faire (elle efface aussi la date de désactivation).
  const activateMutation = useMutation({
    mutationFn: () => membersApi.update(id as string, { status: "active" }),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: () => membersApi.remove(id as string),
    onSuccess: invalidate,
  });

  const cancelScheduledMutation = useMutation({
    mutationFn: () => membersApi.cancelScheduledStatus(id as string),
    onSuccess: invalidate,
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
      bumpIfOwn();
      invalidate();
    },
  });

  const deletePhotoMutation = useMutation({
    mutationFn: () => filesApi.deletePhoto(id as string),
    onSuccess: () => {
      bumpIfOwn();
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

  if (memberQuery.isError || !memberQuery.data) {
    return (
      <DetailUnavailable requete={memberQuery} introuvable="Membre introuvable." retour="/members" />
    );
  }

  const member = memberQuery.data;
  const isOwnAccount = me?.member_id === member.id;
  const isFunctional = member.account_type === "functional";
  const inheritedGroups = member.inherited_groups ?? [];
  // A group both assigned directly and imposed by a current position shows a single,
  // locked chip (the groups modal likewise keeps it checked and disabled): the direct
  // edge only becomes removable once no current position imposes the group. The direct
  // assignment itself is kept — it is what makes the group survive the end of the mandate.
  const inheritedCodes = new Set(inheritedGroups.map((g) => g.code));
  const directGroups = member.groups.filter((code) => !inheritedCodes.has(code));

  const canManage = hasPermission("eticmembers.members.manage");
  const canManageAccess = hasPermission("eticmembers.access.manage");
  const displayName = memberDisplayName(member);
  // Un compte fonctionnel porte un rôle saisi ; une personne, le(s) poste(s) qu'elle occupe
  // cette année (un seul par année de mandat, cf. MandateTimeline).
  const roleLabel = isFunctional
    ? (member.role ?? "")
    : member.mandates
        .filter((m) => m.mandate_year === currentMandateYear)
        .map((m) => m.position)
        .join(", ");

  // Statut décidé par la passation, dit sur la fiche et dans la confirmation de l'annulation.
  const scheduled = member.scheduled_status;
  const scheduledLabel = scheduled ? MEMBER_STATUS_LABELS[scheduled.target_status] : "";
  const scheduledDate = scheduled ? formaterDate(scheduled.apply_on) : "";

  const confirmations: Record<
    ConfirmAction,
    {
      titre: string;
      description: ReactNode;
      details?: ReactNode;
      libelle: string;
      destructif: boolean;
      action: () => Promise<unknown>;
      reset: () => void;
    }
  > = {
    deletePhoto: {
      titre: "Supprimer la photo de profil",
      description: `Supprimer la photo de profil de ${displayName} ?`,
      libelle: "Supprimer",
      destructif: true,
      action: () => deletePhotoMutation.mutateAsync(),
      reset: deletePhotoMutation.reset,
    },
    disable: {
      titre: "Désactiver le membre",
      description: `Désactiver ${displayName} ? Ce compte perdra l'accès aux applications satellites.`,
      libelle: "Désactiver",
      destructif: true,
      action: () => disableMutation.mutateAsync(),
      reset: disableMutation.reset,
    },
    activate: {
      titre: "Activer le membre",
      description: `Activer ${displayName} ? Ce compte retrouvera l'accès aux applications satellites.`,
      libelle: "Activer",
      destructif: false,
      action: () => activateMutation.mutateAsync(),
      reset: activateMutation.reset,
    },
    delete: {
      titre: "Supprimer le membre",
      description: `Supprimer définitivement ${displayName} ?`,
      details: (
        <p className="text-sm text-muted-foreground">
          Cette action est irréversible : le membre et son historique (mandats, groupes, codes de
          connexion) seront supprimés de la base de données.
        </p>
      ),
      libelle: "Supprimer",
      destructif: true,
      action: async () => {
        await deleteMutation.mutateAsync();
        navigate("/members");
      },
      reset: deleteMutation.reset,
    },
    cancelScheduled: {
      titre: "Annuler le changement de statut programmé",
      description: cancelScheduledText,
      libelle: "Annuler le changement",
      destructif: false,
      action: () => cancelScheduledMutation.mutateAsync(),
      reset: cancelScheduledMutation.reset,
    },
  };
  const confirmation = confirmAction ? confirmations[confirmAction] : null;

  return (
    <PageContainer>
      <DetailHeader
        chemin={[
          isFunctional
            ? { libelle: "Comptes fonctionnels", href: "/functional-accounts" }
            : { libelle: "Comptes membres", href: "/members" },
        ]}
        titre={displayName}
        badges={member.is_superadmin ? <SuperadminBadge /> : null}
        // La carte d'identité, juste dessous, redit déjà le nom.
        compact
        tailleActions="lg"
        actions={
          canManage ? (
            <>
              <Button variant="outline" size="lg" onClick={() => setShowEdit(true)}>
                Modifier
              </Button>
              {member.status === "disabled" ? (
                <Button variant="outline" size="lg" onClick={() => askConfirm("activate")}>
                  Activer
                </Button>
              ) : (
                // Mêmes refus que le serveur (409 self_disable / self_delete) : sur sa propre
                // fiche, ni désactiver ni supprimer — le bouton dit pourquoi.
                <TooltipButton
                  variant="outline"
                  size="lg"
                  verrou={selfLock("disable", isOwnAccount)}
                  onClick={() => askConfirm("disable")}
                >
                  Désactiver
                </TooltipButton>
              )}
            </>
          ) : null
        }
        actionsSecondaires={
          canManage
            ? [
                {
                  libelle: "Supprimer ce membre",
                  destructif: true,
                  verrou: selfLock("delete", isOwnAccount),
                  onChoisir: () => askConfirm("delete"),
                },
              ]
            : undefined
        }
      />

      <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
        {/* Colonne de gauche : tout ce qui décrit la personne, dans une seule carte dont les
            filets séparent les groupes d'informations — trois cartes empilées donnaient à lire
            trois objets là où il n'y en a qu'un. */}
        <Card className="min-w-0">
          <CardContent className="flex flex-col divide-y [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-4">
                <AvatarEditor
                  src={member.profile_picture_url ? `/members/${member.id}/photo` : null}
                  initials={memberInitials(member)}
                  refreshKey={photoVersion}
                  canEdit={canManage}
                  uploading={uploadPhotoMutation.isPending}
                  deleting={deletePhotoMutation.isPending}
                  onSelect={(file) => uploadPhotoMutation.mutate(file)}
                  onDelete={() => askConfirm("deletePhoto")}
                  editLabel="Modifier la photo de profil"
                  deleteLabel="Supprimer la photo de profil"
                />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <strong className="text-lg font-semibold tracking-tight break-words">
                    {displayName}
                  </strong>
                  {/* Omis quand il redit le nom : un compte fonctionnel est justement
                      nommé par son rôle. */}
                  {roleLabel && roleLabel !== displayName ? (
                    <span className="text-sm text-muted-foreground">{roleLabel}</span>
                  ) : null}
                  {/* Sans prénom ni nom, `memberDisplayName` retombe sur l'e-mail : ne pas
                      l'afficher deux fois. */}
                  {displayName === member.email ? null : (
                    <span className="text-sm break-all text-muted-foreground">{member.email}</span>
                  )}
                  <div className="mt-1">
                    <MemberStatusBadge status={member.status} />
                  </div>
                  {/* Statut décidé par la passation pour le jour de bascule, encore en attente
                      (parfois échu : le balayage garde le dernier superadministrateur actif). */}
                  {scheduled ? (
                    <p className="mt-1 text-sm text-muted-foreground">
                      Passera « {scheduledLabel} » le{" "}
                      <span className="whitespace-nowrap">{scheduledDate}</span>{" "}
                      (passation).
                      {canManage ? (
                        <>
                          {" "}
                          <Button
                            variant="link"
                            size="inline"
                            onClick={() => {
                              setCancelScheduledText(
                                `${displayName} ne passera pas « ${scheduledLabel} » le ${scheduledDate} : son statut actuel est conservé.`,
                              );
                              askConfirm("cancelScheduled");
                            }}
                          >
                            Annuler
                          </Button>
                        </>
                      ) : null}
                    </p>
                  ) : null}
                </div>
              </div>
              <ErrorBanner erreur={uploadPhotoMutation.error} />
            </div>

            {/* L'état civil ne concerne que les personnes : pour un compte fonctionnel, ce
                groupe disparaît au lieu de poser un filet sur une seule ligne. */}
            {!isFunctional ? (
              <DetailList disposition="pile">
                <DetailItem libelle="Civilité">
                  {member.gender ? GENDER_LABELS[member.gender] : null}
                </DetailItem>
                <DetailItem libelle="Téléphone">
                  {member.phone ? (
                    <a href={`tel:${member.phone}`} className="underline-offset-4 hover:underline">
                      {formaterTelephone(member.phone)}
                    </a>
                  ) : null}
                </DetailItem>
                <DetailItem libelle="Date de naissance">
                  {member.birth_date ? formaterDate(member.birth_date) : null}
                </DetailItem>
              </DetailList>
            ) : null}

            <DetailList disposition="pile">
              <DetailItem libelle="Adresse e-mail">
                {member.email_verified ? "Vérifiée" : "Non vérifiée"}
              </DetailItem>
              <DetailItem libelle="Date de création">
                {formaterDateHeureLongue(member.created_at)}
              </DetailItem>
              <DetailItem libelle="Dernière connexion">
                {member.last_login_at ? (
                  formaterDateHeureLongue(member.last_login_at)
                ) : (
                  <span className="text-muted-foreground">Jamais connecté</span>
                )}
              </DetailItem>
              {/* Identifiants techniques : affichés seulement s'ils existent, sinon ils
                  allongent la carte pour ne rien dire. */}
              {member.hubspot_id ? (
                <DetailItem libelle="Identifiant HubSpot">
                  <span className="font-mono text-xs">{member.hubspot_id}</span>
                </DetailItem>
              ) : null}
              {member.slack_id ? (
                <DetailItem libelle="Identifiant Slack">
                  <span className="font-mono text-xs">{member.slack_id}</span>
                </DetailItem>
              ) : null}
            </DetailList>

            {!isFunctional ? (
              <PermissionGate permission="eticmembers.members.manage">
                <DetailList disposition="pile">
                  <DetailItem libelle="Bulletin d'adhésion (PDF)">
                    <div className="mt-1 flex flex-col gap-2">
                      {/* Deux actions côte à côte : elles se lisent comme une paire, pas comme
                          un bouton flanqué d'un lien de prose. */}
                      <div className="flex flex-wrap items-center gap-2">
                        <FileUploadButton
                          variant="outline"
                          size="sm"
                          accepter={{ "application/pdf": [".pdf"] }}
                          enCours={uploadFormMutation.isPending}
                          onChoisir={([file]) => uploadFormMutation.mutate(file)}
                        >
                          {member.membership_form_url
                            ? "Remplacer le document"
                            : "Transmettre un document"}
                        </FileUploadButton>
                        {member.membership_form_url ? (
                          <Button variant="outline" size="sm" onClick={openMembershipForm}>
                            <FileTextIcon data-icon="inline-start" />
                            Voir le document actuel
                          </Button>
                        ) : (
                          <span className="text-sm text-muted-foreground">
                            Aucun bulletin transmis.
                          </span>
                        )}
                      </div>
                      <ErrorBanner erreur={uploadFormMutation.error} />
                    </div>
                  </DetailItem>
                </DetailList>
              </PermissionGate>
            ) : null}
          </CardContent>
        </Card>

        {/* Colonne de droite : ce à quoi le membre est rattaché. Groupes et permissions sont
            deux moitiés d'une même question — les droits découlent des groupes — donc une
            seule carte à deux sous-parties plutôt que deux cartes qui se suivent. */}
        <div className="flex min-w-0 flex-col gap-6">
          {!isFunctional ? (
            <MandateTimeline
              memberId={member.id}
              memberLabel={`${displayName} (${member.email})`}
              mandates={member.mandates}
            />
          ) : null}

          <SectionCard titre="Accès">
            <div className="flex flex-col divide-y [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
              <div className="flex flex-col gap-3">
                <SubsectionHeader title="Groupes">
                  <PermissionGate permission="eticmembers.access.manage">
                    <Button variant="outline" size="sm" onClick={() => setShowGroups(true)}>
                      <PlusIcon data-icon="inline-start" />
                      Ajouter des groupes
                    </Button>
                  </PermissionGate>
                </SubsectionHeader>
                {directGroups.length === 0 && inheritedGroups.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Aucun groupe.</p>
                ) : (
                  <ul className="flex flex-wrap gap-2" aria-label="Groupes du membre">
                    {directGroups.map((code) => {
                      const name = member.group_names[code] ?? code;
                      return (
                        <li key={code}>
                          {canManageAccess ? (
                            <RemovableBadge
                              libelleRetirer={`Retirer le groupe ${name}`}
                              enCours={
                                removeGroupMutation.isPending &&
                                removeGroupMutation.variables === code
                              }
                              // Un retrait à la fois : les autres attendent la fin du premier.
                              onRetirer={() => {
                                if (!removeGroupMutation.isPending) removeGroupMutation.mutate(code);
                              }}
                            >
                              {name}
                            </RemovableBadge>
                          ) : (
                            <RemovableBadge>{name}</RemovableBadge>
                          )}
                        </li>
                      );
                    })}
                    {inheritedGroups.map((g) => (
                      <li key={`inherited-${g.code}`}>
                        <InheritedGroupBadge group={g} alsoDirect={member.groups.includes(g.code)} />
                      </li>
                    ))}
                  </ul>
                )}
                <ErrorBanner erreur={removeGroupMutation.error} />
              </div>

              <div className="flex flex-col gap-3">
                <SubsectionHeader title="Permissions effectives" />
                <PermissionGroups permissions={member.permissions} />
              </div>
            </div>
          </SectionCard>

          {/* Common to both account types. Read-only card: hidden when empty (a note is
              added/edited through the modal, not here). */}
          {member.notes ? (
            <SectionCard titre="Notes">
              <p className="text-sm whitespace-pre-wrap">{member.notes}</p>
            </SectionCard>
          ) : null}
        </div>
      </div>

      {showGroups ? (
        <MemberGroupsModal
          initialGroups={member.groups}
          inheritedGroups={inheritedGroups}
          onClose={() => {
            setShowGroups(false);
            saveGroupsMutation.reset();
          }}
          onSubmit={(codes) => saveGroupsMutation.mutateAsync(codes)}
        />
      ) : null}

      {showEdit ? (
        <MemberFormModal
          mode="edit"
          initial={member}
          ownAccount={isOwnAccount}
          onClose={() => {
            setShowEdit(false);
            updateMutation.reset();
          }}
          onSubmit={(values) =>
            updateMutation.mutateAsync({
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

      {confirmation ? (
        <ConfirmDialog
          ouvert={confirmOpen}
          onOuvertChange={(ouvert) => {
            setConfirmOpen(ouvert);
            if (!ouvert) confirmation.reset();
          }}
          titre={confirmation.titre}
          description={confirmation.description}
          libelleConfirmer={confirmation.libelle}
          destructif={confirmation.destructif}
          onConfirmer={confirmation.action}
        >
          {confirmation.details}
        </ConfirmDialog>
      ) : null}
    </PageContainer>
  );
}
