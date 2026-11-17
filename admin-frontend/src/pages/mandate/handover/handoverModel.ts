import { getEmptyValue } from "@etic-insa/ui";
import type { SegmentedControlOption } from "@etic-insa/ui";
import type { HandoverDecisionKind, MemberStatus } from "../../../types/api";

/*
 * Ce que partagent la page de passation, ses lignes et ses dialogues : l'état de travail d'une
 * ligne, son état visuel (et sa teinte), et les petits formats.
 */

/** Per-current-mandate working state; `decision === null` means "not treated yet". */
export interface RowDecision {
  decision: HandoverDecisionKind | null;
  position_id: string | null;
  planned_status: MemberStatus | null;
}

/** A future mandate for a member without a current one ("Ajouter un futur mandat"). */
export interface AdditionRow {
  key: string;
  member_id: string | null;
  member_label: string | null;
  position_id: string | null;
  planned_status: MemberStatus;
}

export const EMPTY_DECISION: RowDecision = {
  decision: null,
  position_id: null,
  planned_status: null,
};

/** Visual state of a line, also used by the « statut » filter. */
export type RowState = "untreated" | "keep" | "change" | "leave" | "new" | "invalid";

export const STATE_LABEL: Record<RowState, string> = {
  untreated: "Non traité",
  keep: "Poste conservé",
  change: "Poste modifié",
  leave: "Départ",
  new: "Nouveau mandat",
  invalid: "Ligne invalide",
};

// Les tons de la bibliothèque, un par décision : le segment actif prend la couleur de l'état de
// ligne qu'il produit (conservé = vert, changé = bleu, départ = orange), si bien que le bouton
// et sa ligne se lisent comme une seule et même décision.
export const DECISION_OPTIONS: SegmentedControlOption<HandoverDecisionKind>[] = [
  { valeur: "keep", libelle: "Conserver", ton: "success" },
  { valeur: "change", libelle: "Changer", ton: "info" },
  { valeur: "leave", libelle: "Départ", ton: "warning" },
];

/**
 * Teinte d'une ligne selon son état, dans les mêmes tons que le segment de décision : un fond
 * léger (le texte reste lisible dans les deux thèmes) et un liseré à gauche, qui porte la
 * couleur franche. Une ligne ajoutée (« Nouveau ») est neutre : elle n'a pas de décision, donc
 * pas de segment dont reprendre la couleur. Une ligne non traitée n'est pas teintée.
 */
export const ROW_TINT: Record<RowState, string> = {
  untreated: "",
  keep: "bg-success/10 [&>td:first-child]:shadow-[inset_3px_0_0_var(--color-success)]",
  change: "bg-info/10 [&>td:first-child]:shadow-[inset_3px_0_0_var(--color-info)]",
  leave: "bg-warning/10 [&>td:first-child]:shadow-[inset_3px_0_0_var(--color-warning)]",
  new: "bg-muted/60 [&>td:first-child]:shadow-[inset_3px_0_0_var(--color-muted-foreground)]",
  invalid:
    "bg-destructive/15 [&>td:first-child]:shadow-[inset_3px_0_0_var(--color-destructive)]",
};

/** Colonnes du sélecteur, dans leur ordre par défaut. */
export const COLUMN_KEYS = [
  "position",
  "pole",
  "member_status",
  "email",
  "category",
  "future_pole",
] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];

// All but `future_pole` describe the current mandate and are rendered, in the picker's
// order, on the left side of the table; `future_pole` belongs to the future mandate and
// keeps its fixed place there — the picker only decides whether it shows at all.
export const COLUMN_LABELS: Record<ColumnKey, string> = {
  position: "Poste actuel",
  pole: "Pôle actuel",
  member_status: "Statut actuel",
  email: "E-mail",
  category: "CA",
  future_pole: "Futur pôle",
};

export function poleLabelOf(
  poleNameByCode: Map<string, string>,
  code: string | null | undefined,
): string {
  return code ? (poleNameByCode.get(code) ?? code) : getEmptyValue();
}

let additionSeq = 0;
export function nextAdditionKey(): string {
  additionSeq += 1;
  return `add-${Date.now()}-${additionSeq}`;
}
