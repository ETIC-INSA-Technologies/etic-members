import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * Referme un panneau flottant dès qu'on appuie ailleurs dans la page — le geste qu'on fait
 * naturellement pour « sortir » d'un menu, sans avoir à viser de nouveau le bouton qui l'a
 * ouvert. Partagé par les menus de l'application (`useMenuKeyboard`) et par le sélecteur de
 * colonnes des tableaux.
 *
 * `pointerdown` plutôt que `click` : le panneau se referme à l'appui, donc aussi quand le
 * relâchement part ailleurs (glisser-déposer, sélection de texte).
 */
export function useOutsideDismiss(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onDismiss: () => void,
) {
  // Rafraîchi à chaque rendu : l'écouteur n'est posé qu'à l'ouverture et appellerait sinon
  // la version de la fonction capturée ce jour-là.
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  });

  useEffect(() => {
    if (!active) return;
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      dismissRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [active, ref]);
}
