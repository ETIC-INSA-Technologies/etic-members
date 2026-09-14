import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Garde « une seule fois par affichage de la page » pour un effet qui quitte le SPA
 * (`window.location.replace` vers la reprise SSO).
 *
 * - **StrictMode** exécute un effet deux fois au montage : `claim()` ne répond vrai qu'au
 *   premier appel, la navigation (et son `POST /sso/session`) n'est pas doublée. La garde vit
 *   dans un `useRef` du composant, pas dans un état de module qui survivrait à tout.
 * - **bfcache** (Safari, Firefox) : un retour arrière restaure la page telle qu'on l'a quittée,
 *   garde déjà prise, et aucun effet ne se rejoue. Un `pageshow` avec `persisted` ouvre donc une
 *   nouvelle « génération » : `claim` change d'identité, l'effet qui l'a en dépendance se
 *   rejoue, et la reprise peut repartir.
 *
 * Usage : `const claim = useOncePerPageShow();` puis, dans l'effet, *après* les conditions
 * de sortie, `if (!claim()) return;` — et `claim` dans les dépendances.
 */
export function useOncePerPageShow(): () => boolean {
  const [generation, setGeneration] = useState(0);
  const claimed = useRef<number | null>(null);

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setGeneration((g) => g + 1);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  return useCallback(() => {
    if (claimed.current === generation) return false;
    claimed.current = generation;
    return true;
  }, [generation]);
}
