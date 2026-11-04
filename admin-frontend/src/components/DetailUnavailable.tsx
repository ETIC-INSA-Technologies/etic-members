import { ButtonLink, EmptyState, PageContainer, QueryBoundary } from "@etic-insa/ui";
import type { QueryBoundaryRequete } from "@etic-insa/ui";
import type { ReactNode } from "react";
import { ArrowLeftIcon, SearchXIcon } from "lucide-react";

interface DetailUnavailableProps {
  /** La requête de la fiche, pas encore chargée, en échec, ou chargée sans elle. */
  requete: QueryBoundaryRequete<unknown>;
  /** Ce qu'on dit d'une fiche qui n'existe pas : « Groupe introuvable. ». */
  introuvable: string;
  /** La liste où revenir. */
  retour: string;
  /** Squelette à la forme de la fiche, pendant le chargement. */
  squelette: ReactNode;
}

/**
 * Une fiche sans ses données : squelette pendant le chargement, « introuvable » pour un 404 (ou
 * une liste chargée qui ne la contient pas : les groupes sont lus dans leur liste), bandeau
 * d'erreur avec « Réessayer » pour toute autre panne (réseau, 500…), qui n'est donc jamais
 * annoncée comme une fiche inexistante. Sauf pendant le chargement, un retour vers la liste.
 */
export function DetailUnavailable({
  requete,
  introuvable,
  retour,
  squelette,
}: DetailUnavailableProps) {
  const absente = !requete.isLoading && !requete.isError;
  return (
    <PageContainer>
      {absente ? (
        <EmptyState titre={introuvable} icone={SearchXIcon} />
      ) : (
        <QueryBoundary requete={requete} squelette={squelette} introuvable={introuvable}>
          {/* Sans objet : la fiche s'affiche dès que ses données sont là. */}
          {() => null}
        </QueryBoundary>
      )}
      {requete.isLoading ? null : (
        <div>
          <ButtonLink variant="outline" href={retour}>
            <ArrowLeftIcon data-icon="inline-start" />
            Retour à la liste
          </ButtonLink>
        </div>
      )}
    </PageContainer>
  );
}
