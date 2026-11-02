import type { ReactNode } from "react";
import { Badge } from "@etic-insa/ui";
import { ArrowRightIcon } from "lucide-react";
import type { MemberImportFieldSpec } from "../../../types/api";

function PanelSection({
  title,
  note,
  children,
}: {
  title: string;
  /** Ce que veut dire la liste, sous elle. */
  note?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </section>
  );
}

const LIST = "flex flex-wrap gap-1.5";

/** What the file gave us, what we ignored, and what stays empty — stated up front. */
export function ImportColumnsPanel({
  mappedColumns,
  ignoredColumns,
  missingFields,
  fieldByKey,
}: {
  mappedColumns: Record<string, string>;
  ignoredColumns: string[];
  missingFields: MemberImportFieldSpec[];
  fieldByKey: Map<string, MemberImportFieldSpec>;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <PanelSection title="Colonnes reconnues">
        <ul className={LIST}>
          {Object.entries(mappedColumns).map(([header, key]) => (
            <li key={header}>
              <Badge variant="success">
                {header}
                <ArrowRightIcon aria-label="renseigne" />
                {fieldByKey.get(key)?.label ?? key}
              </Badge>
            </li>
          ))}
        </ul>
      </PanelSection>
      <PanelSection
        title="Colonnes ignorées"
        note={
          ignoredColumns.length === 0
            ? undefined
            : "Elles ne correspondent à aucun champ ETIC Members : elles sont simplement inutilisées."
        }
      >
        {ignoredColumns.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune.</p>
        ) : (
          <ul className={LIST}>
            {ignoredColumns.map((header) => (
              <li key={header}>
                <Badge variant="secondary">{header}</Badge>
              </li>
            ))}
          </ul>
        )}
      </PanelSection>
      <PanelSection
        title="Champs non renseignés par le fichier"
        note={
          missingFields.length === 0
            ? undefined
            : "Vous pouvez saisir ces valeurs à la main dans le tableau."
        }
      >
        {missingFields.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucun : le fichier couvre tous les champs importables.
          </p>
        ) : (
          <ul className={LIST}>
            {missingFields.map((field) => (
              <li key={field.key}>
                <Badge variant={field.required ? "destructive" : "secondary"}>{field.label}</Badge>
              </li>
            ))}
          </ul>
        )}
      </PanelSection>
    </div>
  );
}
