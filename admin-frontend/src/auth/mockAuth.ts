/**
 * Connexion développeur (mock) — **dev uniquement**.
 *
 * Reflète le mode `AUTH_MODE=mock` du backend (voir backend/app/auth/google.py) : un jeton
 * porteur qui est simplement `base64url(JSON)` contenant au moins `sub`. Aucun appel réseau à
 * Google. Le backend refuse ces jetons dès que `APP_ENV=production`, et le bouton qui appelle
 * ce module ne s'affiche que sous `import.meta.env.DEV` — double garde, jamais en production.
 *
 * Le `sub` forgé ici doit correspondre au membre créé par `backend/seeds/seed_dev_admin.py`
 * (superadministrateur), sans quoi le backend répond 404 « Compte non associé à un membre ».
 */

/** Doit rester synchronisé avec backend/seeds/seed_dev_admin.py (DEV_ADMIN_SUB / DEV_ADMIN_EMAIL). */
export const DEV_ADMIN_SUB = "dev-admin";
export const DEV_ADMIN_EMAIL = "dev-admin@etic-insa.com";

/** base64url sans padding d'un JSON, identique à ce que `_b64decode` attend côté backend. */
function base64UrlJson(claims: Record<string, unknown>): string {
  const utf8 = encodeURIComponent(JSON.stringify(claims)).replace(/%([0-9A-F]{2})/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
  return btoa(utf8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Jeton mock du superadmin de développement, à passer à `loginWithToken`. */
export function devAdminToken(): string {
  return base64UrlJson({
    sub: DEV_ADMIN_SUB,
    email: DEV_ADMIN_EMAIL,
    email_verified: true,
  });
}
