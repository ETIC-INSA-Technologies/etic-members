import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { installMatchMedia, setMobileViewport, setSearchDelay } from "@etic-insa/ui/test";

// Le `matchMedia` de happy-dom suit sa fenêtre de 1 024 px, sous le seuil mobile
// d'@etic-insa/ui : sans doublure, tout composant qui passe par `useIsMobile` (le Layout, donc
// toute page montée sous lui) s'afficherait en mobile, sans moyen d'en changer.
installMatchMedia();

// Chaque test part de l'affichage « ordinateur », celui de base ; le mobile s'opte explicitement.
beforeEach(() => setMobileViewport(false));

// Recherches sans pause de frappe (300 ms hors test) : une recherche simulée part aussitôt. Un
// `delai` passé explicitement reste respecté.
setSearchDelay(0);
