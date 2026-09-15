/**
 * Le bloc `.env` qu'un satellite doit recevoir avec son secret.
 *
 * Séparé du dialogue qui l'affiche : c'est la seule partie testable sans DOM, et un module de
 * composant n'exporte que des composants (fast refresh).
 */

/** Ce qu'un satellite doit connaître d'ETIC Members (docs/etic-members-external/AUTHENTICATION.md §2.2). */
export interface EnvSnippetInput {
  code: string;
  secret: string;
  sso_enabled: boolean;
}

/** Chemin, sur l'API, du seul point d'entrée SSO (`GET /api/v1/auth/sso/authorize`). */
const AUTHORIZE_PATH = "/api/v1/auth/sso/authorize";

/**
 * L'origine de l'API, telle qu'un satellite doit la configurer.
 *
 * `API_BASE_URL` porte le préfixe de version (`…/api/v1`) et peut être relatif quand l'admin et
 * l'API sont servis sur la même origine : on le résout contre l'origine de l'admin puis on ne
 * garde que l'origine, puisque les chemins des endpoints externes (`/api/ext/v1/…`) sont
 * construits par le satellite lui-même.
 */
function apiOrigin(apiBaseUrl: string, adminOrigin: string): string {
  try {
    return new URL(apiBaseUrl, adminOrigin || undefined).origin;
  } catch {
    return apiBaseUrl;
  }
}

/**
 * L'URL où un satellite envoie le navigateur pour la connexion SSO (`ETIC_MEMBERS_AUTHORIZE_URL`).
 * Affichée aussi sur la fiche : le SSO s'active après la création, donc après le `.env` initial.
 */
export function authorizeUrl(apiBaseUrl: string, adminOrigin: string): string {
  return `${apiOrigin(apiBaseUrl, adminOrigin)}${AUTHORIZE_PATH}`;
}

/** Les variables d'environnement du satellite, une par ligne, prêtes à coller. */
export function buildEnvSnippet(
  app: EnvSnippetInput,
  apiBaseUrl: string,
  adminOrigin: string,
): string {
  const origin = apiOrigin(apiBaseUrl, adminOrigin);
  const lines = [`ETIC_MEMBERS_API=${origin}`];
  // Le point d'entrée SSO est servi par l'API elle-même (cookie de session lu côté serveur),
  // pas par l'admin : c'est là qu'un satellite envoie le navigateur. Inutile sans SSO — une
  // application qui ne fait que lire des données n'envoie jamais personne s'y connecter.
  if (app.sso_enabled) lines.push(`ETIC_MEMBERS_AUTHORIZE_URL=${authorizeUrl(apiBaseUrl, adminOrigin)}`);
  lines.push(`ETIC_APP_CODE=${app.code}`, `ETIC_APP_SECRET=${app.secret}`);
  return lines.join("\n");
}
