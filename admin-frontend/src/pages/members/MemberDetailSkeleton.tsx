import { Button, Card, CardContent, DetailList, SectionCard, Skeleton } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { AVATAR_SIZE } from "../../components/Avatar";
import {
  SkeletonChips,
  SkeletonDetailHeader,
  SkeletonDetailItem,
  SkeletonLine,
  SkeletonZone,
} from "../../components/Skeletons";
import { GRILLE_FICHE, SECTIONS_SEPAREES, useMemberDetailRights } from "./memberDetailLayout";
import { SubsectionHeader } from "./SubsectionHeader";

/**
 * La fiche d'un membre pendant son chargement, à sa forme : en-tête compact (fil d'Ariane et
 * actions sur une ligne), puis la carte d'identité à gauche et, à droite, les mandats et les
 * accès — mêmes grille et largeurs que `MemberDetailPage`, pour que rien ne saute à l'arrivée
 * des données. Les boutons n'y figurent que si l'utilisateur les verra ; ceux dont le libellé
 * dépend du membre (« Désactiver » ou « Activer », « Transmettre » ou « Remplacer ») sont des
 * barres.
 */
export function MemberDetailSkeleton() {
  const { canManage, canManageOrg, canManageAccess } = useMemberDetailRights();

  return (
    <SkeletonZone>
      <SkeletonDetailHeader compact actions={canManage ? ["w-24", "w-28", "size-9"] : []} />

      <div className={GRILLE_FICHE}>
        <Card className="min-w-0">
          <CardContent className={SECTIONS_SEPAREES}>
            <div className="flex items-center gap-4">
              <Skeleton
                className="shrink-0 rounded-full"
                style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}
              />
              {/* Nom (`text-lg`), poste, e-mail, puis le badge de statut. */}
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <SkeletonLine hauteur="h-7" barre="h-5 w-4/5" />
                <SkeletonLine hauteur="h-5" barre="h-4 w-3/5" />
                <SkeletonLine hauteur="h-5" barre="h-4 w-full" />
                {/* Le vrai badge, aligné sur la ligne de texte, l'occupe sur 22 px. */}
                <SkeletonLine hauteur="mt-1 h-[22px]" barre="h-5 w-14 rounded-full" />
              </div>
            </div>
            <DetailList disposition="pile">
              <SkeletonDetailItem libelle="Civilité" valeur="w-16" />
              <SkeletonDetailItem libelle="Téléphone" valeur="w-32" />
              <SkeletonDetailItem libelle="Date de naissance" valeur="w-28" />
            </DetailList>
            <DetailList disposition="pile">
              <SkeletonDetailItem libelle="Adresse e-mail" valeur="w-20" />
              <SkeletonDetailItem libelle="Date de création" valeur="w-48" />
              <SkeletonDetailItem libelle="Dernière connexion" valeur="w-48" />
            </DetailList>
            {/* Le bulletin d'adhésion, réservé à qui gère les membres. */}
            {canManage ? (
              <DetailList disposition="pile">
                <SkeletonDetailItem libelle="Bulletin d'adhésion (PDF)">
                  <div className="mt-1 flex flex-col gap-2">
                    <Skeleton className="h-7 w-48" />
                    <SkeletonLine hauteur="h-5" barre="h-4 w-36" />
                  </div>
                </SkeletonDetailItem>
              </DetailList>
            ) : null}
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-6">
          {/* Deux années de mandat, séparées d'un filet comme dans `MandateTimeline`. */}
          <SectionCard
            titre="Historique des mandats"
            actions={
              canManageOrg ? (
                <Button variant="outline" size="sm">
                  <PlusIcon data-icon="inline-start" />
                  Ajouter un mandat
                </Button>
              ) : undefined
            }
          >
            <div className="flex flex-col divide-y">
              {[0, 1].map((annee) => (
                <div key={annee} className="flex flex-col gap-2 py-3.5 first:pt-0 last:pb-0">
                  <div className="flex h-5 items-center gap-2">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-5 w-24 rounded-full" />
                  </div>
                  <div className="flex min-h-7 items-center justify-between gap-3">
                    <Skeleton className="h-4 w-40" />
                    {canManageOrg ? <Skeleton className="h-7 w-24" /> : null}
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>

          {/* Groupes puis permissions effectives, séparés d'un filet. */}
          <SectionCard titre="Accès">
            <div className={SECTIONS_SEPAREES}>
              <div className="flex flex-col gap-3">
                <SubsectionHeader title="Groupes">
                  {canManageAccess ? (
                    <Button variant="outline" size="sm">
                      <PlusIcon data-icon="inline-start" />
                      Ajouter des groupes
                    </Button>
                  ) : null}
                </SubsectionHeader>
                <SkeletonChips largeurs={["w-24", "w-32"]} />
              </div>
              <div className="flex flex-col gap-3">
                <SubsectionHeader title="Permissions effectives" />
                <Skeleton className="h-5 w-3/5" />
                <Skeleton className="h-5 w-2/5" />
              </div>
            </div>
          </SectionCard>
        </div>
      </div>
    </SkeletonZone>
  );
}
