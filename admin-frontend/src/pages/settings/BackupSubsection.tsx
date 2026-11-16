import type { ReactNode } from "react";

/** Ce que fait la section, sans ses valeurs : commun à la page et à son squelette. */
export const RESUME_SAUVEGARDES = "Cadence et nombre de copies conservées";

/** Colonnes du tableau des sauvegardes : ce qui est sauvegardé, sa cadence, sa rétention. */
const COLONNES = "md:grid md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_9rem] md:gap-x-8";

/**
 * Les sauvegardes en tableau : les en-têtes de colonne une fois, en haut, puis une ligne par
 * sauvegarde. Sur grand écran, l'en-tête tient lieu de libellé visible : ceux des champs de
 * chaque ligne passent en `sr-only` (les lecteurs d'écran et les ↶ les lisent toujours). Sur
 * téléphone, les colonnes s'empilent : pas d'en-tête, chaque champ garde son libellé.
 */
export function BackupTable({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <div
        aria-hidden
        className={`hidden pb-2 text-xs font-medium text-muted-foreground ${COLONNES}`}
      >
        <span>Sauvegarde</span>
        <span>Cadence</span>
        <span>Copies conservées</span>
      </div>
      <div className="divide-y border-t max-md:border-t-0">{children}</div>
    </div>
  );
}

/** Une ligne du tableau des sauvegardes. Commune à la page des paramètres et à son squelette. */
export function BackupSubsection({
  titre,
  note,
  children,
}: {
  titre: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`flex flex-col gap-4 py-5 max-md:first:pt-1 last:pb-0 md:py-4 md:[&_[data-slot=field-label]]:sr-only md:[&_[data-slot=field-legend]]:sr-only ${COLONNES}`}
    >
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-semibold">{titre}</h3>
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
      {children}
    </section>
  );
}
