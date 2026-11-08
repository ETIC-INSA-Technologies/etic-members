import { ArrowLeftIcon, SearchXIcon } from "lucide-react";
import { ButtonLink, MessageScreen, useDocumentTitle } from "@etic-insa/ui";

// Route `*`, rendue hors de la coquille : une page d'erreur à part entière, centrée dans l'écran.
export function NotFoundPage() {
  // Comme la page d'attente de connexion : l'onglet le dit aussi.
  useDocumentTitle("Page introuvable | ETIC Members");

  return (
    <MessageScreen
      icone={SearchXIcon}
      titre="Page introuvable"
      description="Le lien est peut-être incomplet, ou la page a été déplacée."
      actions={
        <ButtonLink href="/" variant="outline">
          <ArrowLeftIcon data-icon="inline-start" />
          Retour à l'accueil
        </ButtonLink>
      }
    />
  );
}
