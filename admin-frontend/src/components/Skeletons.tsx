import { DetailItem, Skeleton } from "@etic-insa/ui";
import type { ReactNode } from "react";

/*
 * Briques des squelettes de chargement propres à une page. Un squelette reprend la forme de sa
 * page — mêmes conteneurs, grilles et hauteurs de ligne — pour que rien ne saute à l'arrivée des
 * données. Utiliser autant que possible les vrais conteneurs (`PageHeader`, `SectionCard`,
 * `DetailList`, `StatTile`, `DataTable` avec `enChargement`).
 *
 * Règle unique : seules les données deviennent des barres ; le texte fixe reste réel — titres
 * de carte, libellés de `DetailItem`, de champ et de tuile, en-têtes de colonnes, libellés de
 * boutons connus d'avance. Il fait la hauteur et la largeur exactes de la page, qu'une barre
 * n'imite qu'à peu près. Le tout est rendu sous une zone `aria-hidden` (`SkeletonZone`) qu'une
 * seule annonce « Chargement… » remplace pour les lecteurs d'écran ; un `DataTable` en
 * chargement s'annonce lui-même, sans autre annonce autour.
 */

/** L'annonce « Chargement… » d'un squelette, pour les lecteurs d'écran ; une seule par zone. */
export function SkeletonStatus() {
  return (
    <span className="sr-only" role="status">
      Chargement…
    </span>
  );
}

/**
 * La zone d'un squelette : son annonce, puis son contenu, muet (`aria-hidden`) et hors
 * d'atteinte du clavier (`inert` : les vrais contrôles qu'il contient — en-têtes de tri,
 * boutons — ne prennent pas le focus). `className` dispose le contenu (`flex flex-col gap-6`,
 * une grille…) ; l'annonce, hors du flux, n'y ajoute pas d'espace.
 */
export function SkeletonZone({
  className = "flex flex-col gap-6",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <>
      <SkeletonStatus />
      <div aria-hidden inert className={className}>
        {children}
      </div>
    </>
  );
}

/**
 * Une barre dans une ligne de la hauteur du vrai texte : `hauteur` est celle de la ligne
 * (`h-4` pour `text-xs`, `h-5` pour `text-sm`, `h-[22px]` pour un titre de carte, `h-8` pour
 * `text-2xl`…), `barre` la taille de la barre (plus basse, centrée).
 */
export function SkeletonLine({ hauteur, barre }: { hauteur: string; barre: string }) {
  return (
    <div className={`flex items-center ${hauteur}`}>
      <Skeleton className={barre} />
    </div>
  );
}

/** Les classes de `Skeleton` (`@etic-insa/ui`), qui rend un `div` : reprises ici pour une barre
 *  en `span`, seule permise dans du texte (un `<p>`, un titre). */
const CLASSES_SKELETON = "animate-pulse rounded-md bg-muted";

/**
 * Une barre au fil du texte, à la place d'un mot pas encore connu (une année dans un titre, un
 * code dans une phrase) : un `span`, centré sur la ligne. `className` : sa taille (`h-4 w-20`).
 */
export function SkeletonInline({ className }: { className: string }) {
  return <span aria-hidden className={`inline-block align-middle ${CLASSES_SKELETON} ${className}`} />;
}

/**
 * Une barre à la forme d'un texte probable mais pas encore sûr (le message le plus courant d'un
 * champ qui dépend des données) : le texte, invisible, sur un fond par ligne. Elle passe à la
 * ligne aux mêmes endroits que lui, quelle que soit la largeur de sa colonne.
 */
export function SkeletonText({ children }: { children: string }) {
  return (
    <span aria-hidden className={`box-decoration-clone text-transparent ${CLASSES_SKELETON}`}>
      {children}
    </span>
  );
}

/** Une rangée de pastilles (`RemovableBadge`, `Badge` de 28 px) ; `largeurs` : une classe par
 *  pastille. */
export function SkeletonChips({ largeurs }: { largeurs: string[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {largeurs.map((largeur, index) => (
        <Skeleton key={index} className={`h-7 rounded-full ${largeur}`} />
      ))}
    </div>
  );
}

/** Le compteur d'un `DataTableToolbar` (« 24 membres · 1–24 affichés ») tant que la liste
 *  charge, sur sa propre ligne sur téléphone comme le vrai. */
function SkeletonToolbarCount() {
  return (
    <div aria-hidden>
      <SkeletonLine hauteur="h-5" barre="h-4 w-40" />
    </div>
  );
}

/**
 * Le compteur d'un `DataTableToolbar` et ce qui en tient la place : pendant le premier
 * chargement, le vrai dirait « 0 », il n'est donc pas passé ; une barre se met à la place, en
 * tête des `children` de la barre d'outils. Hors chargement, `compteur` tel quel (absent si la
 * requête a échoué sans données : ni nombre ni barre à côté du bandeau d'erreur).
 *
 *     const { compteur, barre } = compteurOuBarre(requete.isLoading, { table, unite });
 *     <DataTableToolbar compteur={compteur}>{barre}…</DataTableToolbar>
 */
export function compteurOuBarre<C>(
  enChargement: boolean,
  compteur: C | undefined,
): { compteur: C | undefined; barre: ReactNode } {
  return enChargement
    ? { compteur: undefined, barre: <SkeletonToolbarCount /> }
    : { compteur, barre: null };
}

/**
 * Une paire libellé / valeur, dans une vraie `DetailList` (dont elle garde la grille) : le vrai
 * libellé, une barre pour la valeur (`valeur` : sa largeur), ou `children` pour une valeur à
 * la forme particulière (badge, deux lignes…).
 */
export function SkeletonDetailItem({
  libelle,
  valeur = "w-32",
  children,
}: {
  libelle: string;
  valeur?: string;
  children?: ReactNode;
}) {
  return (
    <DetailItem libelle={libelle}>
      {children ?? <SkeletonLine hauteur="h-5" barre={`h-4 ${valeur}`} />}
    </DetailItem>
  );
}

/** Boutons d'en-tête de taille `lg` (36 px) ; `largeurs` : une classe par bouton (`w-24`,
 *  `size-9` pour « Plus d'actions »). */
function SkeletonActions({ largeurs }: { largeurs: string[] }) {
  if (largeurs.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {largeurs.map((largeur, index) => (
        <Skeleton key={index} className={`h-9 ${largeur}`} />
      ))}
    </div>
  );
}

interface SkeletonDetailHeaderProps {
  /** Comme `DetailHeader compact` : fil d'Ariane (qui porte le titre) et actions sur une ligne.
   *  Sinon, fil d'Ariane, titre et sa ligne discrète (`meta`), actions à droite du titre. */
  compact?: boolean;
  /** Une classe de largeur par bouton d'action, dans l'ordre ; vide si l'utilisateur n'en a pas. */
  actions?: string[];
}

/** L'en-tête d'une fiche (`DetailHeader`) pendant son chargement, aux mêmes hauteurs ; dans une
 *  `SkeletonZone`. */
export function SkeletonDetailHeader({ compact = false, actions = [] }: SkeletonDetailHeaderProps) {
  if (compact) {
    return (
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <SkeletonLine hauteur="h-5" barre="h-4 w-56 max-w-full" />
        <SkeletonActions largeurs={actions} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <SkeletonLine hauteur="h-5" barre="h-4 w-48 max-w-full" />
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          {/* 12rem : un nom courant. Plus large, la barre renverrait les boutons sous le titre
              sur un téléphone, ce que la vraie page ne fait que pour un nom long. */}
          <SkeletonLine hauteur="h-8" barre="h-6 w-48 max-w-full" />
          <SkeletonLine hauteur="h-5" barre="h-4 w-32" />
        </div>
        <SkeletonActions largeurs={actions} />
      </div>
    </div>
  );
}
