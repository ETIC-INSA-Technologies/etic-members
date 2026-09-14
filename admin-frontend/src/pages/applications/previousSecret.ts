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
