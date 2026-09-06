import { MOBILE_MEDIA_QUERY } from "../hooks/useIsMobile";

/**
 * Doublure de `window.matchMedia` pour jsdom, qui ne l'implémente pas. Une seule requête est
 * connue, celle de `useIsMobile` ; toute autre est réputée ne pas correspondre.
 *
 * Installée une fois pour toutes par `setup.ts`, qui remet l'affichage « ordinateur » avant
 * chaque test. Un test qui veut le téléphone appelle {@link setMobileViewport}(true) — dans un
 * `act()` s'il est déjà monté, puisque les abonnés se re-rendent aussitôt.
 */

type ChangeListener = (event: MediaQueryListEvent) => void;

const listeners = new Set<ChangeListener>();
let mobile = false;

export function setMobileViewport(value: boolean): void {
  if (mobile === value) return;
  mobile = value;
  const event = { matches: value, media: MOBILE_MEDIA_QUERY } as MediaQueryListEvent;
  for (const listener of listeners) listener(event);
}

export function installMatchMedia(): void {
  const matchMedia = (media: string): MediaQueryList => {
    const isMobileQuery = media === MOBILE_MEDIA_QUERY;
    return {
      media,
      // Un accesseur, pas une valeur : le MediaQueryList est mis en cache par le hook, il doit
      // refléter l'état courant à chaque lecture.
      get matches() {
        return isMobileQuery && mobile;
      },
      onchange: null,
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (isMobileQuery && typeof listener === "function") {
          listeners.add(listener as ChangeListener);
        }
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === "function") listeners.delete(listener as ChangeListener);
      },
      // API historique, jamais appelée par le code mais exigée par le type.
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as MediaQueryList;
  };
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: matchMedia });
}
