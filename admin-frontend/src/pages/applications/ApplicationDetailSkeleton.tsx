import { Button, DetailList, SectionCard, Skeleton } from "@etic-insa/ui";
import {
  SkeletonChips,
  SkeletonDetailHeader,
  SkeletonDetailItem,
  SkeletonInline,
  SkeletonLine,
  SkeletonText,
  SkeletonZone,
} from "../../components/Skeletons";
import {
  ANCIEN_SECRET_AUCUN,
  AuthorizeUrlValue,
  DESCRIPTION_DROITS_RATTACHES,
  DESCRIPTION_SECRET,
  DroitsPropresDescription,
} from "./applicationTexts";

/**
 * La fiche d'une application pendant son chargement, à sa forme : en-tête (fil d'Ariane, nom,
 * code, « Modifier », « Révoquer » et « Plus d'actions »), puis ses cinq cartes — informations,
 * secret, SSO (application active, SSO activé : le cas courant), droits rattachés et droits
 * propres —, chacune avec son bouton d'en-tête s'il en a un. La page est réservée à qui gère
 * les accès, qui voit toujours tous ces boutons. Les boutons de l'en-tête restent des barres :
 * leur libellé dépend de l'application (« Révoquer » ou « Réactiver »).
 */
export function ApplicationDetailSkeleton() {
  return (
    <SkeletonZone>
      <SkeletonDetailHeader actions={["w-20", "w-22", "size-9"]} />

      <SectionCard titre="Informations">
        <DetailList>
          <SkeletonDetailItem libelle="URL principale" valeur="w-48" />
          <SkeletonDetailItem libelle="Description" valeur="w-64" />
        </DetailList>
      </SectionCard>

      <SectionCard
        titre="Secret d'application"
        description={DESCRIPTION_SECRET}
        actions={<Button variant="outline">Régénérer le secret</Button>}
      >
        <DetailList>
          {/* Le message du cas courant, qui tient sur deux lignes dans une colonne étroite. */}
          <SkeletonDetailItem libelle="Ancien secret">
            <SkeletonText>{ANCIEN_SECRET_AUCUN}</SkeletonText>
          </SkeletonDetailItem>
        </DetailList>
      </SectionCard>

      <SectionCard titre="Connexion SSO" actions={<Button variant="outline">Configurer le SSO</Button>}>
        <DetailList>
          {/* Le badge « Activé ». */}
          <SkeletonDetailItem libelle="Connexion des membres via ETIC Members">
            <Skeleton className="h-5 w-16 rounded-full" />
          </SkeletonDetailItem>
          {/* Une URL de retour, en `text-xs`. */}
          <SkeletonDetailItem libelle="URLs de retour">
            <SkeletonLine hauteur="h-4" barre="h-3 w-56 max-w-full" />
          </SkeletonDetailItem>
          {/* Connue d'avance : la même pour toutes les applications. */}
          <SkeletonDetailItem libelle="URL d'autorisation">
            <AuthorizeUrlValue />
          </SkeletonDetailItem>
        </DetailList>
      </SectionCard>

      <SectionCard
        titre="Droits rattachés"
        description={DESCRIPTION_DROITS_RATTACHES}
        actions={<Button variant="outline">Gérer les droits</Button>}
      >
        {/* Un scope : le cas courant, et une seule ligne sur téléphone comme lui. */}
        <SkeletonChips largeurs={["w-60"]} />
      </SectionCard>

      <SectionCard
        titre="Droits propres"
        description={<DroitsPropresDescription code={<SkeletonInline className="h-3 w-24" />} />}
      >
        <SkeletonChips largeurs={["w-56", "w-48"]} />
      </SectionCard>
    </SkeletonZone>
  );
}
