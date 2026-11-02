import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DraftResumeDialog,
  formaterDate,
  formaterDateHeureLongue,
} from "@etic-insa/ui";
import type { DraftResumeDialogProps } from "@etic-insa/ui";
import type { HandoverDraft } from "../../../types/api";

/**
 * Le dialogue de reprise, dit pour une passation. Un brouillon préparé pour une autre année de
 * mandat (le changement de mandat a eu lieu depuis) ne peut qu'être abandonné.
 */
export function HandoverResumeDialog({
  draft,
  nextYear,
  ...props
}: { draft: HandoverDraft; nextYear: string } & Pick<
  DraftResumeDialogProps,
  "erreur" | "onReprendre" | "onRepartir" | "onQuitter"
>) {
  const sameYear = draft.target_year === nextYear;
  const completed = draft.completed_at !== null;
  return (
    <DraftResumeDialog
      {...props}
      titre="Préparation existante"
      description={`${
        completed
          ? `Une passation pour ${draft.target_year} a déjà été menée à son terme et enregistrée`
          : `Une préparation pour ${draft.target_year} est en cours`
      } (dernière modification le ${formaterDateHeureLongue(draft.updated_at)}).`}
      reprenable={sameYear}
      libelleRepartir="Repartir de zéro"
    >
      {sameYear ? (
        <p>
          Vous pouvez reprendre les changements au même point, ou repartir de zéro (le brouillon
          sera supprimé — les mandats et statuts déjà enregistrés ne sont pas affectés).
        </p>
      ) : (
        <p>
          Cette préparation concerne une autre année de mandat que {nextYear} : elle ne peut pas
          être reprise, seul un nouveau départ est possible.
        </p>
      )}
    </DraftResumeDialog>
  );
}

/** Après l'enregistrement : la date d'application des statuts, et le retour aux mandats. */
export function HandoverDoneDialog({
  nextYear,
  applyOn,
  onClose,
}: {
  nextYear: string;
  applyOn: string;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Passation enregistrée</DialogTitle>
        </DialogHeader>
        <p>
          Les mandats {nextYear} ont été enregistrés. Les statuts prévus seront appliqués
          automatiquement le <strong>{formaterDate(applyOn)}</strong> ; jusqu'à cette date, les
          membres conservent leur statut et leur accès actuels.
        </p>
        <DialogFooter>
          <Button onClick={onClose}>Retour aux mandats</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
