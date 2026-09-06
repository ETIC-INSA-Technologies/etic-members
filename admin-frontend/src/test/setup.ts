import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";
import { installMatchMedia, setMobileViewport } from "./matchMedia";

// jsdom n'a pas de `matchMedia` : sans doublure, tout composant qui passe par `useIsMobile`
// (le Layout, donc toute page montée sous lui) planterait au montage.
installMatchMedia();

// Chaque test part de l'affichage « ordinateur », celui de base ; le mobile s'opte explicitement.
beforeEach(() => setMobileViewport(false));
