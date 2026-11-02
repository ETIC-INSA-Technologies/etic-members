/**
 * Les erreurs que l'API signale en renvoyant le navigateur sur `/login?error=<code>`.
 *
 * Séparé de la page (un module de composant n'exporte que des composants, fast refresh) et
 * extensible : un code inconnu reçoit un message générique plutôt que rien — la reprise SSO a
 * échoué, l'utilisateur doit au moins le savoir.
 */
const LOGIN_ERROR_MESSAGES: Record<string, string> = {
  // `GET /auth/sso/authorize` a déjà tenté une fois (`_sso_attempt`) et le cookie de session
  // n'est toujours pas revenu : cookies tiers bloqués, navigation privée stricte…
  sso_cookie_unavailable:
    "Impossible d'établir la session SSO : votre navigateur n'a pas renvoyé le cookie de " +
    "session d'ETIC Members. Vérifiez que les cookies ne sont pas bloqués pour ce site, puis " +
    "réessayez depuis l'application.",
  // L'import CSV a désactivé le compte de l'admin qui l'enregistrait : sa session est révoquée,
  // la page d'import l'a déconnecté (`self_disabled` de la réponse).
  self_disabled:
    "L'import est enregistré, mais il a désactivé votre propre compte : vous avez été " +
    "déconnecté. Un autre administrateur peut le réactiver.",
};

/** Le message à afficher pour un `?error=` de la page de login, ou null s'il n'y en a pas. */
export function describeLoginError(code: string | null | undefined): string | null {
  if (!code) return null;
  const known = LOGIN_ERROR_MESSAGES[code];
  if (known) return known;
  // Le code vient de l'URL : on ne reproduit que ce qui ressemble à un identifiant.
  const shown = /^[a-z0-9_.-]{1,64}$/i.test(code) ? ` (${code})` : "";
  return `La connexion n'a pas pu aboutir${shown}. Réessayez, puis contactez un administrateur si le problème persiste.`;
}
