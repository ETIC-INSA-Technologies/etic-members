import { Badge, ConfirmDialog, compte, getEmptyValue } from "@etic-insa/ui";
import { ArrowRightIcon } from "lucide-react";
import { personDisplayName } from "../../../utils/memberName";
import { displayValueOrEmpty } from "./fieldValue";
import {
  RECAP_ITEM,
  RecapGroup,
  RecapList,
  RecapNote,
  RecapStat,
  RecapStats,
  RowIdentity,
} from "./ImportRecap";
import type {
  MemberImportFieldSpec,
  MemberImportPreviewResponse,
  MemberImportRowOut,
} from "../../../types/api";

/** Le nom de la ligne ; l'e-mail s'affiche déjà dessous (`RowIdentity`), d'où « Sans nom ». */
function memberLabel(row: MemberImportRowOut): string {
  return (
    personDisplayName({
      first_name: row.values.first_name,
      last_name: row.values.last_name,
      email: "",
    }) || "Sans nom"
  );
}

/** « ancienne → nouvelle » valeur d'un champ, dans la liste des différences. */
function Change({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <div className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-3 text-xs">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted-foreground line-through">{before}</span>
        <ArrowRightIcon aria-label="devient" className="size-3 shrink-0" />
        <span className="font-medium">{after}</span>
      </dd>
    </div>
  );
}

interface MemberImportSummaryDialogProps {
  plan: MemberImportPreviewResponse;
  fields: MemberImportFieldSpec[];
  /** L'enregistrement : le dialogue l'attend (impossible à fermer d'ici là) et affiche son échec. */
  onConfirm: () => Promise<unknown>;
  onCancel: () => void;
}

/**
 * Pre-commit recap: what the import will write, on whom, and what still blocks it.
 *
 * The reading order is the decision order — the counts first (is this the file I meant?), then
 * anything blocking, then the exact per-member changes. Updates are the delicate part, since they
 * overwrite an existing record: each one is shown as an explicit ancienne → nouvelle valeur diff,
 * field by field. The confirm button stays locked while a blocking error remains: the commit
 * endpoint would refuse the plan anyway (409).
 */
export function MemberImportSummaryDialog({
  plan,
  fields,
  onConfirm,
  onCancel,
}: MemberImportSummaryDialogProps) {
  const labelOf = (key: string) => fields.find((f) => f.key === key)?.label ?? key;

  const created = plan.rows.filter((r) => r.action === "create");
  const updated = plan.rows.filter((r) => r.action === "update");
  const unchanged = plan.rows.filter((r) => r.action === "unchanged");
  const skipped = plan.rows.filter((r) => r.action === "skip");
  const invalid = plan.rows.filter((r) => r.action === "none");

  const blocking = plan.errors.length + invalid.length;
  const writes = plan.counts.to_create + plan.counts.to_update;

  const mandates = plan.counts.mandates_to_create;
  // Reading the numbers back as a sentence: the tiles say how many, this says what happens.
  const description = [
    writes === 0
      ? "Aucune ligne à écrire : rien ne sera modifié."
      : `${compte(writes, "ligne")} ${writes > 1 ? "seront écrites" : "sera écrite"} en base. Les autres sont laissées telles quelles.`,
    mandates > 0
      ? `${compte(mandates, "mandat")} ${mandates > 1 ? "seront créés" : "sera créé"} sur l'année ${plan.mandate_year}.`
      : null,
    plan.counts.duplicates > 0
      ? `${compte(plan.counts.duplicates, "doublon")} d'adresse e-mail dans le fichier.`
      : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    // Pas de fermeture pendant l'enregistrement : le résultat doit s'afficher (ConfirmDialog).
    <ConfirmDialog
      ouvert
      onAnnuler={onCancel}
      taille="lg"
      titre="Confirmer l'import"
      description={description}
      destructif={false}
      libelleConfirmer="Confirmer l'import"
      libelleAnnuler="Revenir au tableau"
      verrou={
        plan.can_commit ? undefined : "Corrigez les erreurs bloquantes avant d'enregistrer."
      }
      onConfirmer={onConfirm}
    >
      <RecapStats>
        <RecapStat ton="success" value={plan.counts.to_create} label="à créer" />
        <RecapStat value={plan.counts.to_update} label="à mettre à jour" />
        <RecapStat value={plan.counts.unchanged} label="déjà à jour" />
        <RecapStat value={plan.counts.skipped} label="ignorées" />
        <RecapStat ton="destructive" value={plan.counts.invalid} label="en erreur" />
      </RecapStats>

      {blocking > 0 ? (
        <section
          aria-labelledby="import-recap-erreurs"
          className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
        >
          <h3 id="import-recap-erreurs" className="flex items-center gap-2 font-medium">
            Erreurs bloquantes <Badge variant="destructive">{blocking}</Badge>
          </h3>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {plan.errors.map((err) => (
              <li key={err}>{err}</li>
            ))}
            {invalid.map((row) => (
              <li key={row.key}>
                <strong className="font-medium">{row.values.email || "(sans e-mail)"}</strong>{" "}
                {[
                  ...row.errors,
                  ...Object.entries(row.field_errors).map(
                    ([field, message]) => `${labelOf(field)} : ${message}`,
                  ),
                  // Le poste n'est pas une colonne de fiche : il porte son propre message.
                  ...(row.position_error ? [`Poste d'affectation : ${row.position_error}`] : []),
                ].join(" · ")}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            Ces lignes ne peuvent pas être enregistrées en l'état. Revenez au tableau pour les
            corriger ou les ignorer.
          </p>
        </section>
      ) : null}

      <div className="flex flex-col gap-2">
        <RecapGroup title="Membres créés" count={created.length} defaultOpen>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            Colonnes écrites :{" "}
            {plan.filled_fields.length > 0
              ? plan.filled_fields.map((key) => (
                  <Badge key={key} variant="secondary">
                    {labelOf(key)}
                  </Badge>
                ))
              : "aucune"}
          </div>
          <RecapList>
            {created.map((row) => (
              <li key={row.key} className={RECAP_ITEM}>
                <RowIdentity name={memberLabel(row)} email={row.values.email} />
                {row.mandate_action === "create" ? (
                  <Badge variant="outline">
                    {row.position}
                    <span className="sr-only"> (mandat {plan.mandate_year})</span>
                  </Badge>
                ) : null}
              </li>
            ))}
          </RecapList>
        </RecapGroup>

        <RecapGroup title="Membres existants mis à jour" count={updated.length} defaultOpen>
          <RecapNote>
            Seules les valeurs ci-dessous sont réécrites. Une cellule vide du fichier n'efface
            rien.
          </RecapNote>
          <RecapList>
            {updated.map((row) => (
              <li key={row.key} className="flex flex-col gap-1.5 py-2">
                <RowIdentity
                  name={row.existing?.label ?? memberLabel(row)}
                  email={row.existing?.email ?? row.values.email}
                />
                <dl className="flex flex-col gap-1">
                  {row.conflicts.map((c) => (
                    <Change
                      key={c.field}
                      label={labelOf(c.field)}
                      before={displayValueOrEmpty(c.field, c.current)}
                      after={displayValueOrEmpty(c.field, c.incoming)}
                    />
                  ))}
                  {row.mandate_action === "create" ? (
                    <Change
                      label={`Poste ${plan.mandate_year}`}
                      before={getEmptyValue()}
                      after={row.position ?? ""}
                    />
                  ) : null}
                </dl>
              </li>
            ))}
          </RecapList>
        </RecapGroup>

        <RecapGroup title="Membres déjà à jour" count={unchanged.length}>
          <RecapNote>Rien à écrire : le fichier ne dit rien de neuf.</RecapNote>
          <RecapList>
            {unchanged.map((row) => (
              <li key={row.key} className={RECAP_ITEM}>
                <RowIdentity
                  name={row.existing?.label ?? memberLabel(row)}
                  email={row.existing?.email ?? row.values.email}
                />
              </li>
            ))}
          </RecapList>
        </RecapGroup>

        <RecapGroup title="Lignes ignorées" count={skipped.length}>
          <RecapNote>Décochées dans le tableau : non importées.</RecapNote>
          <RecapList>
            {skipped.map((row) => (
              <li key={row.key} className={RECAP_ITEM}>
                <RowIdentity name={memberLabel(row)} email={row.values.email} />
              </li>
            ))}
          </RecapList>
        </RecapGroup>
      </div>
    </ConfirmDialog>
  );
}
