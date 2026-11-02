/**
 * Libellés lisibles des actions du journal d'audit.
 *
 * Le backend enregistre des codes (`member.created`, `sso.refresh_reuse_detected`) passés en
 * littéraux à `audit.record(...)` : il n'en tient aucune énumération. Cette table est donc tenue
 * à la main, à partir de `grep -rhoE 'action="[a-z_.]+"' backend/app` plus l'unique code
 * construit dynamiquement (`member.membership_form.deleted`, services/system.py).
 *
 * Un code absent de la table n'est jamais affiché nu si on peut faire mieux : `resource.verbe`
 * connu donne « Création — resource », sinon le code brut s'affiche tel quel.
 */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "application.created": "Application déclarée",
  "application.updated": "Application modifiée",
  "application.deleted": "Application supprimée",
  "application.revoked": "Application révoquée",
  "application.secret_rotated": "Secret d'application régénéré",
  "application.previous_secret_revoked": "Ancien secret invalidé",
  "application.previous_secret_used": "Ancien secret utilisé",
  "application_permission.added": "Droit rattaché à une application",
  "application_permission.removed": "Droit détaché d'une application",
  "authz.denied": "Lecture des droits refusée",
  "backup.run_requested": "Sauvegarde lancée manuellement",
  "directory.read": "Consultation de l'annuaire",
  "group.created": "Groupe créé",
  "group.updated": "Groupe modifié",
  "group.deleted": "Groupe supprimé",
  "group_permission.added": "Permission ajoutée à un groupe",
  "group_permission.removed": "Permission retirée d'un groupe",
  "handover.status_scheduled": "Changement de statut planifié",
  "mandate.created": "Mandat créé",
  "mandate.updated": "Mandat modifié",
  "mandate.deleted": "Mandat supprimé",
  "mandate.handover_committed": "Passation confirmée",
  "mandate.handover_cancelled": "Passation annulée",
  "mandate.status_changes_rescheduled": "Changements de statut replanifiés",
  "member.created": "Membre créé",
  "member.updated": "Membre modifié",
  "member.deleted": "Membre supprimé",
  "member.disabled": "Membre désactivé",
  "member.status_applied": "Statut de membre appliqué",
  "member.status_skipped": "Statut de membre non appliqué",
  "member.status_schedule_cancelled": "Statut programmé annulé",
  "member.import_committed": "Import CSV confirmé",
  "member.import_cancelled": "Import CSV annulé",
  "member.hubspot_id_linked": "Identifiant HubSpot lié",
  "member.hubspot_id_link_refused": "Liaison HubSpot refusée",
  "member.membership_form.accessed": "Bulletin d'adhésion consulté",
  "member.membership_form.updated": "Bulletin d'adhésion transmis",
  "member.membership_form.deleted": "Bulletin d'adhésion supprimé",
  "member.photo.updated": "Photo de profil modifiée",
  "member.photo.deleted": "Photo de profil supprimée",
  "member.storage_file.accessed": "Fichier de membre consulté",
  "member_group.added": "Membre ajouté à un groupe",
  "member_group.removed": "Membre retiré d'un groupe",
  "permission.created": "Permission créée",
  "permission.updated": "Permission modifiée",
  "permission.deleted": "Permission supprimée",
  "pole.created": "Pôle créé",
  "pole.updated": "Pôle modifié",
  "pole.deleted": "Pôle supprimé",
  "position.created": "Poste créé",
  "position.updated": "Poste modifié",
  "position.deleted": "Poste supprimé",
  "settings.updated": "Paramètres modifiés",
  "sso.code_issued": "Code SSO émis",
  "sso.token_issued": "Jeton SSO émis",
  "sso.token_refreshed": "Jeton SSO renouvelé",
  "sso.all_tokens_revoked": "Tous les jetons SSO révoqués",
  "sso.token_exchange_failed": "Échange de code SSO refusé",
  "sso.refresh_failed": "Renouvellement SSO refusé",
  "sso.refresh_reuse_detected": "Réutilisation d'un jeton SSO détectée",
  "sso.introspection_failed": "Introspection SSO refusée",
  "storage.file.deleted": "Fichier supprimé du stockage",
};

const VERB_LABELS: Record<string, string> = {
  created: "Création",
  updated: "Modification",
  deleted: "Suppression",
  added: "Ajout",
  removed: "Retrait",
  revoked: "Révocation",
};

/** Libellé à afficher pour un code d'action ; retombe sur le code quand rien ne s'applique. */
export function auditActionLabel(code: string): string {
  const known = AUDIT_ACTION_LABELS[code];
  if (known) return known;
  const dot = code.lastIndexOf(".");
  if (dot > 0) {
    const verb = VERB_LABELS[code.slice(dot + 1)];
    if (verb) return `${verb} — ${code.slice(0, dot)}`;
  }
  return code;
}
