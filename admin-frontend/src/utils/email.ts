/**
 * Forme d'une adresse e-mail : « quelque chose@domaine.extension », sans espace ni second « @ ».
 * La même règle que le serveur (`_EMAIL_RE`, backend/app/schemas/member.py), qui reste
 * l'autorité : ce contrôle ne sert qu'à le dire avant l'envoi.
 */
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const EMAIL_INVALID_MESSAGE = "Adresse e-mail invalide.";

export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value);
}
