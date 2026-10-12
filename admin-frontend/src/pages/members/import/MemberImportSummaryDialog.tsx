import type { ReactNode } from "react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { Badge } from "../../../components/Badge";
import { ArrowRightIcon } from "../../../components/Icons";
import { displayValueOrEmpty } from "./fieldValue";
import type {
  MemberImportFieldSpec,
  MemberImportPreviewResponse,
  MemberImportRowOut,
} from "../../../types/api";

/** A headline count. The tone says what the number *means* before it is read: what gets written
 * (créations, mises à jour), what does not (déjà à jour, ignorées), what blocks (erreurs). */
function Stat({
  value,
  label,
  tone,
}: {
  value: number;
  label: string;
  tone: "create" | "update" | "quiet" | "danger";
}) {
  // A zero is dimmed whatever its tone: "0 erreur" must not shout in red.
  const classes = ["import-recap-stat", `is-${tone}`, value === 0 ? "is-zero" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes}>
      <span className="import-recap-stat-value">{value}</span>
      <span className="import-recap-stat-label">{label}</span>
    </div>
  );
}

/** A foldable group of rows. Only the sections that carry an action open by default; what the
 * import will *not* touch stays collapsed — present, auditable, but out of the way. */
function Group({
  title,
  items,
  defaultOpen,
  children,
}: {
  title: string;
  items: MemberImportRowOut[];
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <details className="import-recap-group" open={defaultOpen}>
      <summary>
        {title} <Badge>{items.length}</Badge>
      </summary>
      {children}
    </details>
  );
}

/** One member, named the way a human would name them, with the e-mail that keyed the match. */
function RowIdentity({ name, email }: { name: string; email: string | null | undefined }) {
  return (
    <div className="import-recap-identity">
      <strong>{name}</strong>
      {email ? <span className="mono text-muted">{email}</span> : null}
    </div>
  );
}

function memberLabel(row: MemberImportRowOut): string {
  const full = [row.values.first_name, row.values.last_name].filter(Boolean).join(" ").trim();
  return full || "Sans nom";
}

interface MemberImportSummaryDialogProps {
  plan: MemberImportPreviewResponse;
  fields: MemberImportFieldSpec[];
  busy: boolean;
  error: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Pre-commit recap: what the import will write, on whom, and what still blocks it.
 *
 * The reading order is the decision order — the counts first (is this the file I meant?), then
 * anything blocking, then the exact per-member changes. Updates are the delicate part, since they
 * overwrite an existing record: each one is shown as an explicit ancienne → nouvelle valeur diff,
 * field by field. The confirm button stays disabled while a blocking error remains: the commit
 * endpoint would refuse the plan anyway (409).
 */
export function MemberImportSummaryDialog({
  plan,
  fields,
  busy,
  error,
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

  return (
    <Modal
      title="Confirmer l'import"
      className="modal-lg"
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Revenir au tableau
          </Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            disabled={busy || !plan.can_commit}
            title={
              plan.can_commit ? undefined : "Corrigez les erreurs bloquantes avant d'enregistrer."
            }
          >
            {busy ? "Enregistrement…" : "Confirmer l'import"}
          </Button>
        </>
      }
    >
      {error ? <ErrorBanner error={error} /> : null}

      <div className="import-recap-stats">
        <Stat tone="create" value={plan.counts.to_create} label="à créer" />
        <Stat tone="update" value={plan.counts.to_update} label="à mettre à jour" />
        <Stat tone="quiet" value={plan.counts.unchanged} label="déjà à jour" />
        <Stat tone="quiet" value={plan.counts.skipped} label="ignorées" />
        <Stat tone="danger" value={plan.counts.invalid} label="en erreur" />
      </div>

      {/* Reading the numbers back as a sentence: the tiles say how many, this says what happens. */}
      <p className="import-recap-lead">
        {writes === 0
          ? "Aucune ligne à écrire : rien ne sera modifié."
          : `${writes} ligne(s) seront écrites en base. Les autres sont laissées telles quelles.`}
        {plan.counts.mandates_to_create > 0
          ? ` ${plan.counts.mandates_to_create} mandat(s) seront créés sur l'année ${plan.mandate_year}.`
          : ""}
        {plan.counts.duplicates > 0
          ? ` ${plan.counts.duplicates} doublon(s) d'adresse e-mail dans le fichier.`
          : ""}
      </p>

      {blocking > 0 ? (
        <section className="import-recap-errors">
          <h3>
            Erreurs bloquantes <Badge variant="danger">{blocking}</Badge>
          </h3>
          <ul>
            {plan.errors.map((err) => (
              <li key={err}>{err}</li>
            ))}
            {invalid.map((row) => (
              <li key={row.key}>
                <strong>{row.values.email || "(sans e-mail)"}</strong>{" "}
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
          <p className="text-muted">
            Ces lignes ne peuvent pas être enregistrées en l'état. Revenez au tableau pour les
            corriger ou les ignorer.
          </p>
        </section>
      ) : null}

      <Group title="Membres créés" items={created} defaultOpen>
        <p className="import-recap-note">
          Colonnes écrites :{" "}
          {plan.filled_fields.length > 0 ? (
            plan.filled_fields.map((key) => (
              <Badge key={key} variant="neutral">
                {labelOf(key)}
              </Badge>
            ))
          ) : (
            <span className="text-muted">aucune</span>
          )}
        </p>
        <ul className="import-recap-list">
          {created.map((row) => (
            <li key={row.key}>
              <RowIdentity name={memberLabel(row)} email={row.values.email} />
              {row.mandate_action === "create" ? (
                <Badge variant="neutral" title={`Mandat ${plan.mandate_year}`}>
                  {row.position}
                </Badge>
              ) : null}
            </li>
          ))}
        </ul>
      </Group>

      <Group title="Membres existants mis à jour" items={updated} defaultOpen>
        <p className="import-recap-note text-muted">
          Seules les valeurs ci-dessous sont réécrites. Une cellule vide du fichier n'efface rien.
        </p>
        <ul className="import-recap-list">
          {updated.map((row) => (
            <li key={row.key}>
              <RowIdentity
                name={row.existing?.label ?? memberLabel(row)}
                email={row.existing?.email ?? row.values.email}
              />
              <dl className="import-recap-diff">
                {row.conflicts.map((c) => (
                  <div key={c.field}>
                    <dt>{labelOf(c.field)}</dt>
                    <dd>
                      <span className="import-recap-before">
                        {displayValueOrEmpty(c.field, c.current)}
                      </span>
                      <ArrowRightIcon size={12} />
                      <span className="import-recap-after">
                        {displayValueOrEmpty(c.field, c.incoming)}
                      </span>
                    </dd>
                  </div>
                ))}
                {row.mandate_action === "create" ? (
                  <div>
                    <dt>Poste {plan.mandate_year}</dt>
                    <dd>
                      <span className="import-recap-before">—</span>
                      <ArrowRightIcon size={12} />
                      <span className="import-recap-after">{row.position}</span>
                    </dd>
                  </div>
                ) : null}
              </dl>
            </li>
          ))}
        </ul>
      </Group>

      <Group title="Membres déjà à jour" items={unchanged}>
        <p className="import-recap-note text-muted">Rien à écrire : le fichier ne dit rien de neuf.</p>
        <ul className="import-recap-list">
          {unchanged.map((row) => (
            <li key={row.key}>
              <RowIdentity
                name={row.existing?.label ?? memberLabel(row)}
                email={row.existing?.email ?? row.values.email}
              />
            </li>
          ))}
        </ul>
      </Group>

      <Group title="Lignes ignorées" items={skipped}>
        <p className="import-recap-note text-muted">Décochées dans le tableau : non importées.</p>
        <ul className="import-recap-list">
          {skipped.map((row) => (
            <li key={row.key}>
              <RowIdentity name={memberLabel(row)} email={row.values.email} />
            </li>
          ))}
        </ul>
      </Group>
    </Modal>
  );
}
