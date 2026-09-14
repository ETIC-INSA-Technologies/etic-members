import type { NavigateFunction } from "react-router-dom";
import { ApiError } from "../api/client";
import { ssoApi } from "../api/sso";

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
 * /login, une seule fois. Une **erreur réseau** (status 0), elle, est rejetée à l'appelant : y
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
      if (err instanceof ApiError && err.status === 0) throw err;
      /* 401 et autres : l'endpoint serveur le dira, une fois */
    }
  }
  if (replace) window.location.replace(resume);
  else window.location.assign(resume);
}

/**
 * Où aller une fois la session ouverte : la reprise SSO s'il y en a une, sinon la page
 * d'accueil (« / » choisit entre membres et profil selon les permissions, cf. App.tsx).
 */
export function continueAfterLogin(
  resume: string | null,
  navigate: NavigateFunction,
  options: ResumeSsoOptions = {},
): Promise<void> {
  if (resume) return resumeSso(resume, options);
  navigate("/", { replace: true });
  return Promise.resolve();
}
