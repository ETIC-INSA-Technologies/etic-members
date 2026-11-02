import type { NavigateFunction } from "react-router-dom";
import {
  CODE_DELAI_DEPASSE,
  CODE_REPONSE_NON_JSON,
  CODE_RESEAU,
  ErreurApi,
} from "@etic-insa/auth";
import { ssoApi } from "../api/sso";

/**
 * Échecs de `establishSession` qui disent que l'API elle-même est hors d'atteinte : l'endpoint
 * d'autorisation, sur la même API, ne répondrait pas mieux. On reste donc sur place avec le
 * message du client commun, et l'appelant peut réessayer.
 *
 * - `network_error` : aucune réponse (comportement d'avant le client commun) ;
 * - `delai_depasse` : rien en 30 s, la navigation pendrait autant puis finirait sur une page
 *   d'erreur du navigateur (avant, sans délai, l'appel attendait indéfiniment) ;
 * - `reponse_non_json` : `/api` sert l'`index.html` du proxy, défaut de déploiement qui doit se
 *   voir ; l'endpoint aboutirait sur la même page.
 *
 * `redirection_refusee` n'en est pas : l'API a répondu (redirection d'un proxy, barre oblique),
 * une navigation complète suit la redirection et l'endpoint tranche comme sur un 401.
 */
const API_INJOIGNABLE: ReadonlySet<string> = new Set([
  CODE_RESEAU,
  CODE_DELAI_DEPASSE,
  CODE_REPONSE_NON_JSON,
]);

/**
 * Le retour vers l'endpoint d'autorisation SSO de l'API après un login (ou une invite de
 * complétion de profil) : **l'unique** chemin par lequel le SPA y renvoie le navigateur.
 *
 * Pas de verrou ici : la garde anti-double exécution (StrictMode) appartient aux effets qui
 * déclenchent la navigation (`hooks/useOncePerPageShow.ts`, `ran` dans AuthCallbackPage). Un
 * verrou de module, jamais relâché après une navigation réussie, bloquait la reprise après un
 * retour arrière servi par le bfcache.
 */

export interface ResumeSsoOptions {
  /**
   * (Ré)établir d'abord le cookie SSO depuis la session Bearer. Vrai par défaut : une session
   * antérieure au cookie, ou ouverte en mode mock, n'est ainsi pas renvoyée au login. Faux juste
   * après l'échange Google, dont la réponse a déjà posé le cookie.
   */
  establish?: boolean;
  /** `location.replace` (défaut) : `/login?resume=…` ne doit pas rester dans l'historique. */
  replace?: boolean;
}

/**
 * Navigue vers l'URL de reprise SSO — une navigation complète, hors du routeur.
 *
 * `resume` doit déjà être validé (`utils/ssoResume.ts`). Un échec de `establishSession` en 401
 * n'empêche pas de partir : l'endpoint constatera lui-même l'absence de cookie et renverra vers
 * /login, une seule fois. Les échecs de `API_INJOIGNABLE`, eux, sont rejetés à l'appelant : y
 * naviguer n'aboutirait qu'à une page d'erreur du navigateur, autant l'afficher ici.
 */
export async function resumeSso(
  resume: string,
  { establish = true, replace = true }: ResumeSsoOptions = {},
): Promise<void> {
  if (establish) {
    try {
      await ssoApi.establishSession();
    } catch (err) {
      if (err instanceof ErreurApi && API_INJOIGNABLE.has(err.code)) throw err;
      /* 401, redirection refusée et autres : l'endpoint serveur le dira, une fois */
    }
  }
  if (replace) window.location.replace(resume);
  else window.location.assign(resume);
}

export interface ContinueAfterLoginOptions extends ResumeSsoOptions {
  /** Page du SPA d'où vient le login (`next`, déjà validé par `utils/ssoResume.ts`). */
  next?: string | null;
}

/**
 * Où aller une fois la session ouverte : la reprise SSO s'il y en a une, sinon la page d'où
 * l'on venait (`next` : session expirée, lien profond), sinon la page d'accueil (« / » choisit
 * entre membres et profil selon les permissions, cf. App.tsx).
 */
export function continueAfterLogin(
  resume: string | null,
  navigate: NavigateFunction,
  { next = null, ...options }: ContinueAfterLoginOptions = {},
): Promise<void> {
  if (resume) return resumeSso(resume, options);
  navigate(next ?? "/", { replace: true });
  return Promise.resolve();
}
