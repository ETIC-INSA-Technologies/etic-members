import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@etic-insa/ui";
import { MONO } from "../../../utils/classes";
import {
  RECAP_ITEM,
  RecapGroup,
  RecapList,
  RecapNote,
  RecapStat,
  RecapStats,
} from "./ImportRecap";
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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import terminé</DialogTitle>
          {result.created > 0 || result.mandates_created > 0 ? (
            <DialogDescription className="flex flex-col gap-1">
              {result.created > 0 ? (
                <span>
                  Le compte Google des membres créés sera lié automatiquement à leur première
                  connexion.
                </span>
              ) : null}
              {result.mandates_created > 0 ? (
                <span>
                  {result.mandates_created > 1
                    ? `${result.mandates_created} mandats créés`
                    : "1 mandat créé"}{" "}
                  sur l'année de mandat en cours.
                </span>
              ) : null}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        <RecapStats>
          <RecapStat ton="success" value={result.created} label="créés" />
          <RecapStat value={result.updated} label="mis à jour" />
          <RecapStat value={result.unchanged} label="déjà à jour" />
          <RecapStat value={result.skipped} label="ignorées" />
        </RecapStats>

        {groups.length > 0 ? (
          <div className="flex flex-col gap-2">
            {groups.map(([reason, rows]) => (
              <RecapGroup key={reason} title={REASON_TITLE[reason]} count={rows.length}>
                <RecapNote>{REASON_NOTE[reason]}</RecapNote>
                <RecapList>
                  {rows.map((row) => (
                    <li key={row.email ?? `${reason}-sans-email`} className={RECAP_ITEM}>
                      <span className={MONO}>{row.email ?? "(sans e-mail)"}</span>
                    </li>
                  ))}
                </RecapList>
              </RecapGroup>
            ))}
          </div>
        ) : null}

        <DialogFooter>
          <Button onClick={onClose}>Retour aux membres</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
