import { ArrowLeftIcon, SearchXIcon } from "lucide-react";
import { ButtonLink, CenteredScreen, useDocumentTitle } from "@etic-insa/ui";

// Route `*`, rendue hors de la coquille : une page d'erreur à part entière, centrée dans l'écran.
export function NotFoundPage() {
  // Comme la page d'attente de connexion : l'onglet le dit aussi.
  useDocumentTitle("Page introuvable | ETIC Members");

  return (
    <CenteredScreen>
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <SearchXIcon className="size-6" aria-hidden="true" />
        </div>
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">Page introuvable</h1>
          <p className="text-sm text-muted-foreground">
            Le lien est peut-être incomplet, ou la page a été déplacée.
          </p>
        </div>
        <ButtonLink href="/" variant="outline">
          <ArrowLeftIcon data-icon="inline-start" />
          Retour à l'accueil
        </ButtonLink>
      </div>
    </CenteredScreen>
  );
}
