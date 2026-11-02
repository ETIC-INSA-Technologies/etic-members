import { formaterDateHeure } from "@etic-insa/ui";
import type { Application } from "../../types/api";

/**
 * L'échéance du chevauchement de secrets, si l'ancien secret est **encore** accepté : après
 * une rotation, le serveur l'honore jusqu'à `previous_secret_expires_at`. Une échéance passée
 * (ou absente) ne laisse rien à invalider.
 */
export function previousSecretDeadline(
  application: Pick<Application, "previous_secret_expires_at">,
  now: number = Date.now(),
): string | null {
  const deadline = application.previous_secret_expires_at;
  if (!deadline) return null;
  const time = new Date(deadline).getTime();
  return Number.isNaN(time) || time <= now ? null : deadline;
}

/** Le message du ConfirmDialog, partagé par le dialogue du secret et la liste. */
export function revokePreviousSecretMessage(name: string): string {
  return (
    `Invalider dès maintenant l'ancien secret de « ${name} » ? Toute instance du satellite ` +
    "qui n'a pas encore reçu le nouveau secret recevra des 401 jusqu'à sa mise à jour."
  );
}

/**
 * Le message du ConfirmDialog de rotation, partagé par la liste et la fiche. Une rotation ne
 * coupe pas le secret actuel : le serveur le garde valide pendant la période de transition
 * (`APPLICATION_SECRET_OVERLAP_SECONDS`, 24 h par défaut). Mais il ne garde qu'UN ancien
 * secret : une rotation pendant une transition coupe aussitôt le plus ancien.
 */
export function rotateSecretMessage(
  application: Pick<Application, "name" | "previous_secret_expires_at">,
): string {
  const deadline = previousSecretDeadline(application);
  const intro = `Générer un nouveau secret pour « ${application.name} » ? `;
  const overlap =
    "L'actuel restera accepté pendant la période de transition (24 h par défaut) : déployez " +
    "le nouvel ETIC_APP_SECRET avant son échéance, le satellite recevra ensuite des 401.";
  if (!deadline) return intro + overlap;
  return (
    intro +
    `Une transition est déjà en cours : l'ancien secret, encore accepté jusqu'au ` +
    `${formaterDateHeure(deadline)}, cessera immédiatement de fonctionner. ` +
    overlap
  );
}

/** Le message du ConfirmDialog de révocation, partagé par la liste et la fiche. */
export function revokeApplicationMessage(name: string): string {
  return (
    `Révoquer « ${name} » ? Elle ne pourra plus appeler l'API, ni avec son secret actuel ni ` +
    "avec l'ancien, et la connexion SSO de ses membres échouera. Elle reste réactivable."
  );
}
