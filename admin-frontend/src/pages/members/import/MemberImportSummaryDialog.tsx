import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { Badge } from "../../../components/Badge";
import type {
  MemberImportFieldSpec,
  MemberImportPreviewResponse,
  MemberImportRowOut,
} from "../../../types/api";

function Section({
  title,
  items,
  detail,
}: {
  title: string;
  items: MemberImportRowOut[];
  detail: (row: MemberImportRowOut) => React.ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <div className="handover-summary-section">
      <h3>
        {title} <Badge>{items.length}</Badge>
      </h3>
      <ul>
        {items.map((row) => (
          <li key={row.key}>
            <strong>{row.values.email}</strong> — {detail(row)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function memberLabel(row: MemberImportRowOut): string {
  const full = [row.values.first_name, row.values.last_name].filter(Boolean).join(" ").trim();
  return full || "sans nom";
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
 * Pre-commit recap: who will be created, which existing members the admin chose to update
 * and with what, what is left out, and every error still blocking the save. The confirm
 * button stays disabled while the plan carries a blocking error — the commit endpoint
 * would refuse it anyway (409).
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

  return (
    <Modal
      title="Récapitulatif de l'import"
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
            title={plan.can_commit ? undefined : "Corrigez les erreurs bloquantes avant d'enregistrer."}
          >
            {busy ? "Enregistrement…" : `Confirmer et importer ${plan.counts.to_create} membre(s)`}
          </Button>
        </>
      }
    >
      {error ? <ErrorBanner error={error} /> : null}

      <div className="handover-warning">
        <strong>{plan.counts.to_create}</strong> membre(s) seront créés
        {plan.counts.to_update > 0 ? (
          <>
            {" "}
            et <strong>{plan.counts.to_update}</strong> membre(s) déjà enregistré(s) seront
            complété(s) — leur adresse e-mail figure dans le fichier. Seuls les champs que le
            fichier renseigne sont écrits ; les cellules vides ne modifient rien
          </>
        ) : null}
        . {plan.counts.skipped} ligne(s) ignorée(s), {plan.counts.duplicates} doublon(s) dans le
        fichier, {plan.counts.invalid} ligne(s) en erreur.
        <div className="import-summary-fields">
          Champs renseignés pour les nouveaux membres :{" "}
          {plan.filled_fields.length > 0 ? (
            plan.filled_fields.map((key) => (
              <Badge key={key} variant="neutral">
                {labelOf(key)}
              </Badge>
            ))
          ) : (
            <span className="text-muted">aucun</span>
          )}
        </div>
      </div>

      {plan.errors.length > 0 || invalid.length > 0 ? (
        <div className="handover-summary-section handover-summary-errors">
          <h3>
            Erreurs bloquantes <Badge variant="danger">{plan.errors.length + invalid.length}</Badge>
          </h3>
          <ul>
            {plan.errors.map((err) => (
              <li key={err}>{err}</li>
            ))}
            {invalid.map((row) => (
              <li key={row.key}>
                <strong>{row.values.email || "(sans e-mail)"}</strong> —{" "}
                {[...row.errors, ...Object.entries(row.field_errors).map(
                  ([field, message]) => `${labelOf(field)} : ${message}`,
                )].join(" ")}
              </li>
            ))}
          </ul>
          <p className="text-muted">Ces lignes ne peuvent pas être enregistrées en l'état.</p>
        </div>
      ) : null}

      <Section
        title="Membres créés"
        items={created}
        detail={(row) => memberLabel(row)}
      />
      <Section
        title="Membres existants mis à jour"
        items={updated}
        detail={(row) => (
          <>
            {row.existing?.label}
            {" — "}
            {row.conflicts.map((c, i) => (
              <span key={c.field}>
                {i > 0 ? ", " : ""}
                {labelOf(c.field)} : <span className="text-muted">{c.current ?? "vide"}</span> →{" "}
                <strong>{c.incoming}</strong>
              </span>
            ))}
          </>
        )}
      />
      <Section
        title="Membres déjà à jour (rien à écrire)"
        items={unchanged}
        detail={(row) => row.existing?.label ?? memberLabel(row)}
      />
      <Section
        title="Lignes ignorées (non importées)"
        items={skipped}
        detail={(row) => memberLabel(row)}
      />
    </Modal>
  );
}
