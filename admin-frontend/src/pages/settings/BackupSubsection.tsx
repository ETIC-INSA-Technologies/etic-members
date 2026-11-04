import type { ReactNode } from "react";

/** Une moitié de la carte « Sauvegardes » : ce qui est sauvegardé, sa cadence, sa rétention.
 *  Commune à la page des paramètres et à son squelette de chargement. */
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
    <section className="flex flex-col gap-5">
      <h3 className="text-sm font-semibold">
        {titre} <span className="font-normal text-muted-foreground">— {note}</span>
      </h3>
      {children}
    </section>
  );
}
