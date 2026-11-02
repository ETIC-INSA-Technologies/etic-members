import type { ReactNode } from "react";
import { ErrorBoundary as BibliothequeErrorBoundary } from "@etic-insa/ui";

/**
 * Le filet sous le rendu, sur l'`ErrorBoundary` de la bibliothèque (message, détail technique
 * replié, « Réessayer », « Retour à l'accueil »). Reste ici : le paragraphe propre à Members sur
 * le brouillon d'import ou de passation, que le serveur conserve.
 *
 * Deux boundaries dans l'application : une **par page**, dans la coquille (la navigation
 * survit), et une **à la racine**, pour ce qui casserait la coquille elle-même. `resetKey` (la
 * route courante) remonte le boundary quand on change de page.
 */
interface Props {
  children: ReactNode;
  /** Changer cette valeur réinitialise le boundary (typiquement : le chemin de la route). */
  resetKey?: string;
  /** Contexte affiché à l'admin (« la page », « l'application »). */
  scope?: string;
}

export function ErrorBoundary({ children, resetKey, scope }: Props) {
  return (
    <BibliothequeErrorBoundary
      cleReinitialisation={resetKey}
      portee={scope ?? "la page"}
      message="Si vous étiez en train de préparer un import ou une passation, votre brouillon est enregistré sur le serveur : rouvrez l'utilitaire, il vous proposera de le reprendre."
    >
      {children}
    </BibliothequeErrorBoundary>
  );
}
