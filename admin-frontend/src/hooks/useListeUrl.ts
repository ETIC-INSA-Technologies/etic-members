import { creerEtatListeRouteur } from "@etic-insa/ui";
import { useSearchParams } from "react-router-dom";

/**
 * `useListUrlState` branché sur react-router : recherche, filtres, tri et page d'une liste
 * vivent dans l'URL (écrite sans nouvelle entrée d'historique), si bien que revenir en arrière
 * depuis une fiche retrouve la liste telle qu'on l'avait laissée.
 */
export const useListeUrl = creerEtatListeRouteur(useSearchParams);
