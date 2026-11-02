import type { ReactNode } from "react";
import { Disclosure, StatGrid, StatTile, cn } from "@etic-insa/ui";
import type { StatusTon } from "@etic-insa/ui";
import { MONO } from "../../../utils/classes";

/*
 * Briques communes au récapitulatif avant import et au compte rendu après : mêmes tuiles et
 * mêmes groupes repliables, pour que l'« avant » et l'« après » d'un import se lisent comme le
 * même écran.
 */

/** La rangée des chiffres clés, lus avant toute liste : « est-ce bien le fichier voulu ? ».
 *  Tuiles étroites : les cinq tiennent sur une ligne d'un grand dialogue. */
export function RecapStats({ children }: { children: ReactNode }) {
  return (
    <StatGrid largeurMin="7rem" className="gap-2">
      {children}
    </StatGrid>
  );
}

/** A headline count. The tone says what the number *means* before it is read: what gets written
 * (créations), what blocks (erreurs). A zero is dimmed whatever its tone: « 0 erreur » must not
 * shout in red. */
export function RecapStat({
  value,
  label,
  ton = "neutral",
}: {
  value: number;
  label: string;
  ton?: StatusTon;
}) {
  return (
    <StatTile
      libelle={label}
      valeur={value}
      ton={value === 0 ? "neutral" : ton}
      className={cn(value === 0 && "opacity-60")}
    />
  );
}

/** A foldable group of rows. Only the sections that carry an action open by default; what the
 * import will *not* touch stays collapsed — present, auditable, but out of the way. */
export function RecapGroup({
  title,
  count,
  defaultOpen = false,
  children,
}: {
  title: string;
  count: number;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <Disclosure variante="carte" titre={title} compteur={count} defautOuvert={defaultOpen}>
      {children}
    </Disclosure>
  );
}

/** La note d'un groupe, sous son titre. */
export function RecapNote({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** La liste des lignes d'un groupe. */
export function RecapList({ children }: { children: ReactNode }) {
  return <ul className="flex flex-col divide-y">{children}</ul>;
}

export const RECAP_ITEM = "flex flex-wrap items-start justify-between gap-2 py-2";

/** One member, named the way a human would name them, with the e-mail that keyed the match. */
export function RowIdentity({ name, email }: { name: string; email: string | null | undefined }) {
  return (
    <div className="flex min-w-0 flex-col">
      <strong className="font-medium">{name}</strong>
      {email ? (
        <span className={cn(MONO, "truncate text-muted-foreground")}>{email}</span>
      ) : null}
    </div>
  );
}
