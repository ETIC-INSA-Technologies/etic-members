import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { Badge } from "../../../components/Badge";
import type {
  MemberImportCommitResponse,
  SkippedReason,
  SkippedRow,
} from "../../../types/api";

/**
 * Why a line was left out, said once per group rather than once per line.
 *
 * The server sends a code; the wording lives here. Repeating « Ligne ignorée : exclue de l'import
 * par l'administrateur. » on every single row drowned the only thing that varies — the e-mail —
 * under a sentence the reader had already understood.
 */
const REASON_TITLE: Record<SkippedReason, string> = {
  excluded_by_admin: "Lignes que vous avez exclues",
  already_up_to_date: "Membres déjà à jour",
};

const REASON_NOTE: Record<SkippedReason, string> = {
  excluded_by_admin: "Décochées dans le tableau : elles n'ont pas été importées.",
  already_up_to_date: "Le fichier ne disait rien de neuf sur eux : rien n'a été réécrit.",
};

/** Groups in a stable, meaningful order rather than in the order the rows happened to arrive. */
const REASON_ORDER: SkippedReason[] = ["excluded_by_admin", "already_up_to_date"];

function groupByReason(rows: SkippedRow[]): [SkippedReason, SkippedRow[]][] {
  return REASON_ORDER.map(
    (reason) => [reason, rows.filter((r) => r.reason === reason)] as [SkippedReason, SkippedRow[]],
  ).filter(([, items]) => items.length > 0);
}

function Stat({
  value,
  label,
  tone,
}: {
  value: number;
  label: string;
  tone: "create" | "update" | "quiet";
}) {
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

interface MemberImportDoneDialogProps {
  result: MemberImportCommitResponse;
  onClose: () => void;
}

/**
 * The post-import report: what was written, and what was not — the latter grouped by reason.
 * Same tiles and foldable groups as the pre-commit recap, so the "before" and the "after" of an
 * import read as the same screen.
 */
export function MemberImportDoneDialog({ result, onClose }: MemberImportDoneDialogProps) {
  const groups = groupByReason(result.skipped_rows);

  return (
    <Modal
      title="Import terminé"
      className="modal-lg"
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Retour aux membres
        </Button>
      }
    >
      <div className="import-recap-stats">
        <Stat tone="create" value={result.created} label="créés" />
        <Stat tone="update" value={result.updated} label="mis à jour" />
        <Stat tone="quiet" value={result.unchanged} label="déjà à jour" />
        <Stat tone="quiet" value={result.skipped} label="ignorées" />
      </div>

      {result.created > 0 ? (
        <p className="import-recap-lead">
          Le compte Google des membres créés sera lié automatiquement à leur première connexion.
        </p>
      ) : null}
      {result.mandates_created > 0 ? (
        <p className="import-recap-lead">
          {result.mandates_created} mandat(s) créé(s) sur l'année de mandat en cours.
        </p>
      ) : null}

      {groups.map(([reason, rows]) => (
        <details key={reason} className="import-recap-group">
          <summary>
            {REASON_TITLE[reason]} <Badge>{rows.length}</Badge>
          </summary>
          <p className="import-recap-note text-muted">{REASON_NOTE[reason]}</p>
          <ul className="import-recap-list">
            {rows.map((row) => (
              <li key={row.email ?? `${reason}-sans-email`}>
                <span className="mono">{row.email ?? "(sans e-mail)"}</span>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </Modal>
  );
}
