import type { ReactNode } from "react";

/** Titre discret d'une sous-partie de carte (les groupes, puis les droits qui en découlent) et
 *  son bouton ; commun à la fiche d'un membre et à son squelette de chargement. */
export function SubsectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </div>
  );
}
