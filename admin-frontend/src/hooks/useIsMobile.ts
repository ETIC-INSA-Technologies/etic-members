import { useSyncExternalStore } from "react";

/**
 * Seuil sous lequel l'application passe en « affichage mobile ». Une seule source de vérité :
 * le CSS ne connaît pas ce nombre, il réagit à la classe `.is-mobile` que le `Layout` pose
 * d'après ce hook. Changer de seuil se fait donc ici, et nulle part ailleurs.
 *
 * 1024px englobe les téléphones et les tablettes, en portrait comme en paysage (1024px) : la
 * colonne latérale de 232px y mange encore près d'un quart de la largeur, trop pour les
 * tableaux de l'admin.
 */
export const MOBILE_MEDIA_QUERY = "(max-width: 1024px)";

// Un seul MediaQueryList pour toute l'application : `matchMedia` en créerait un neuf à chaque
// rendu, et `useSyncExternalStore` compare les snapshots par identité, pas leur contenu.
let mediaQuery: MediaQueryList | null = null;

function query(): MediaQueryList | null {
  if (mediaQuery) return mediaQuery;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  mediaQuery = window.matchMedia(MOBILE_MEDIA_QUERY);
  return mediaQuery;
}

function subscribe(onChange: () => void): () => void {
  const mql = query();
  if (!mql) return () => {};
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getSnapshot(): boolean {
  return query()?.matches ?? false;
}

// Sans `matchMedia` (rendu hors navigateur), on est sur ordinateur : l'affichage de base.
function getServerSnapshot(): boolean {
  return false;
}

/**
 * Vrai quand la fenêtre est plus étroite que {@link MOBILE_MEDIA_QUERY}. Réactif : un
 * redimensionnement ou une rotation d'écran re-rend les composants abonnés.
 *
 * À réserver aux endroits où la *structure* doit différer entre mobile et ordinateur (un
 * tiroir à la place d'une colonne, des cartes à la place d'un tableau). Une simple différence
 * de mise en forme se règle en CSS sous `.app-shell.is-mobile`, sans ce hook.
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
