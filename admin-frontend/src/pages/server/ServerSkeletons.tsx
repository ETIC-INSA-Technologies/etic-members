import {
  Card,
  DetailList,
  SectionCard,
  Skeleton,
  StatGrid,
  StatTile,
} from "@etic-insa/ui";
import {
  SkeletonDetailItem,
  SkeletonInline,
  SkeletonLine,
  SkeletonZone,
} from "../../components/Skeletons";

/*
 * Les onglets de la page Serveur pendant leur chargement, à leur forme (voir
 * `components/Skeletons.tsx`). Le corps reprend la forme d'un serveur en service — tuiles,
 * courbe, tableaux des sauvegardes —, pas celle d'un poste de développement sans stockage.
 */

/** La valeur d'une vraie `StatTile` pas encore connue (dans sa ligne de `text-2xl`). */
export function SkeletonStatValue() {
  return <SkeletonInline className="h-6 w-28" />;
}

/** L'indication d'une vraie `StatTile` pas encore connue (dans sa ligne de `text-xs`). */
export function SkeletonStatIndication() {
  return <SkeletonInline className="h-3 w-36 max-w-full" />;
}

/** Le panneau de verdict (`VerdictPanel`) : signe rond, phrase, détail, et l'action à droite
 *  quand l'onglet en a une (`action` : sa largeur ; son libellé dépend de l'état). */
export function SkeletonVerdict({ action }: { action?: string }) {
  return (
    <Card className="flex-row flex-wrap items-center gap-3.5 px-4 py-3.5">
      <Skeleton className="size-9 shrink-0 rounded-full" />
      <div className="flex min-w-48 flex-1 flex-col gap-0.5">
        <SkeletonLine hauteur="h-6" barre="h-5 w-56 max-w-full" />
        <SkeletonLine hauteur="h-4" barre="h-3 w-96 max-w-full" />
      </div>
      {action ? <Skeleton className={`h-8 ${action}`} /> : null}
    </Card>
  );
}

/** Mémoire ou disque : l'anneau, puis le libellé et le détail chiffré. */
function SkeletonUsageRing() {
  return (
    <div className="flex min-w-0 items-center gap-5">
      <Skeleton className="size-28 shrink-0 rounded-full lg:size-36" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <SkeletonLine hauteur="h-6 lg:h-7" barre="h-4 w-28 lg:h-5" />
        <SkeletonLine hauteur="h-5 lg:h-6" barre="h-3.5 w-36 lg:h-4" />
      </div>
    </div>
  );
}

/**
 * L'onglet Métriques : les quatre vraies tuiles (libellés compris), la carte
 * « Système » (courbe du processeur à gauche, anneaux de la mémoire et du disque à droite,
 * mêmes grille et hauteurs que `ResourceCharts`), la carte « Base de données » et la ligne de
 * l'instantané. Les tuiles et l'en-tête des courbes sont colorés selon l'état, inconnu ici :
 * tons neutres. Pas de verdict : le panneau n'apparaît que s'il y a un point d'attention.
 */
export function MetricsSkeleton() {
  return (
    <SkeletonZone className="flex flex-col gap-4">
      <StatGrid>
        {[
          { libelle: "Base de données", href: "/server?tab=storage" },
          { libelle: "Erreurs ouvertes", href: "/server?tab=errors" },
          { libelle: "Sauvegardes", href: "/server?tab=backups" },
          { libelle: "API en ligne depuis" },
        ].map(({ libelle, href }) => (
          <StatTile
            key={libelle}
            libelle={libelle}
            href={href}
            valeur={<SkeletonStatValue />}
            indication={<SkeletonStatIndication />}
          />
        ))}
      </StatGrid>

      <SectionCard titre="Système">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <div className="flex min-w-0 flex-col gap-1">
                <SkeletonLine hauteur="h-6 lg:h-7" barre="h-4 w-28 lg:h-5" />
                {/* La charge en `text-3xl`, puis le nombre de cœurs. */}
                <SkeletonLine hauteur="h-9" barre="h-7 w-32" />
              </div>
              {/* Les trois périodes de la courbe. */}
              <Skeleton className="h-8 w-36" />
            </div>
            <Skeleton className="h-52 w-full" />
            {/* La légende (`CpuLegend`, dans le module chargé à la demande avec recharts) : une
                barre par entrée, à sa largeur, pour passer à la ligne comme elle (deux lignes
                sur téléphone). */}
            <div className="flex flex-wrap justify-center gap-x-5 gap-y-1.5">
              {["w-52", "w-28", "w-40"].map((largeur) => (
                <SkeletonLine key={largeur} hauteur="h-4" barre={`h-3 ${largeur}`} />
              ))}
            </div>
          </div>
          <div className="flex items-center justify-center">
            <div className="flex w-fit max-w-full flex-col gap-6 lg:gap-8">
              <SkeletonUsageRing />
              <SkeletonUsageRing />
            </div>
          </div>
        </div>
      </SectionCard>

      <SectionCard titre="Base de données">
        <DetailList>
          <SkeletonDetailItem libelle="Moteur" valeur="w-24" />
          <SkeletonDetailItem libelle="Taille" valeur="w-16" />
          <SkeletonDetailItem libelle="Connexions actives" valeur="w-8" />
        </DetailList>
      </SectionCard>

      <p className="text-sm text-muted-foreground">
        Instantané du <SkeletonInline className="h-4 w-32" /> — actualisation automatique toutes
        les 30 secondes.
      </p>
    </SkeletonZone>
  );
}
