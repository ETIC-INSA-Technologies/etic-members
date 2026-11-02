import { creerClientHttp, signalerNonAuthentifie, type OptionsClientHttp } from "@etic-insa/auth";
import { API_BASE_URL } from "../config";
import { getToken, clearToken } from "../auth/tokenStorage";

/**
 * Délai maximal des appels de `apiLong`, au-delà du confort de 30 s du client commun : envoi ou
 * lecture d'un fichier (jusqu'à 5 Mo, sur une connexion lente) et traitements en masse côté
 * serveur (import ou passation de 500 lignes, brouillons de même taille, actions sur une
 * sélection ou sur toute une liste filtrée). Pour une écriture, abandonner trop tôt afficherait
 * un échec alors que le serveur a pu tout enregistrer.
 */
export const DELAI_APPEL_LONG_MS = 120_000;

/**
 * Options communes aux deux clients de l'API, sur le client HTTP commun de `@etic-insa/auth` :
 * enveloppe d'erreur (`ErreurApi`), chaîne de requête sans valeurs vides, `FormData` envoyé tel
 * quel, délai maximal.
 *
 * - Jeton Bearer lu à chaque requête dans `tokenStorage`. Les redirections sont refusées
 *   (défaut avec un jeton) : chaque chemin s'écrit exactement comme sa route FastAPI.
 * - Sur tout 401, le jeton est oublié et `EVENEMENT_NON_AUTHENTIFIE` (`@etic-insa/auth`) part :
 *   `AuthContext` ouvre la fenêtre de reconnexion.
 * - Aucune politique de cookie par défaut : l'API est Bearer seulement et `fetch` (`same-origin`)
 *   n'envoie aucun cookie. `credentials: "include"` est réservé, par requête, aux trois appels
 *   qui posent ou effacent le cookie SSO (connexion, déconnexion, `/auth/sso/session`) : sans
 *   lui, le navigateur ignorerait le `Set-Cookie` d'une réponse d'une autre origine.
 */
const OPTIONS_API: OptionsClientHttp = {
  base: API_BASE_URL,
  jeton: getToken,
  surNonAuthentifie: () => {
    clearToken();
    signalerNonAuthentifie();
  },
};

/** Client de l'API, délai par défaut du client commun (30 s). */
export const api = creerClientHttp(OPTIONS_API);

/**
 * Le même client, avec le délai long (`DELAI_APPEL_LONG_MS`) : seul passage des fichiers et des
 * opérations de masse, plutôt qu'un `delaiMax` répété appel par appel.
 */
export const apiLong = creerClientHttp({ ...OPTIONS_API, delaiMax: DELAI_APPEL_LONG_MS });

/**
 * Gabarit de chemin d'API dont chaque valeur interpolée est encodée comme **un** segment
 * (`encodeURIComponent`) : `chemin\`/members/${id}\``. Un identifiant venu de l'adresse
 * (`useParams` décode `%20` en espace) ou un code saisi atteint ainsi le serveur, qui répond
 * 404 ou 422, au lieu d'être refusé par le client (`TypeError` « Chemin d'API invalide ») ou de
 * changer de route (`/`, `?`, `#`).
 */
export function chemin(morceaux: TemplateStringsArray, ...valeurs: (string | number)[]): string {
  return String.raw({ raw: morceaux }, ...valeurs.map((v) => encodeURIComponent(String(v))));
}
