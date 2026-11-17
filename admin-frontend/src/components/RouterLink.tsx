import { creerLienRouteur } from "@etic-insa/ui";
import { Link } from "react-router-dom";

/**
 * Lien du routeur pour les composants d'@etic-insa/ui qui en rendent un (`AppShell`,
 * `DetailHeader`, `ButtonLink`…) : ils passent `href` comme à un `<a>`. Donné une fois pour
 * toutes par le `LienProvider` d'`App.tsx` ; défini au niveau du module, donc stable. Sans
 * `href`, un lien désactivé, jamais une adresse devinée.
 */
export const RouterLink = creerLienRouteur(Link);
