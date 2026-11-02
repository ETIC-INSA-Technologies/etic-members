import type { MemberImportFieldSpec, Position } from "../../../types/api";

/**
 * Visual state of a line, also used by the « état » filter and by the counters.
 *
 * `ready` vs `update` is not the admin's choice: the e-mail is the member's unique identifier, so
 * a line whose address is already in base updates, any other creates. Only the server knows which,
 * hence `pending` — defaulting to `ready` (green, « Création ») would announce a creation for a
 * line about to update an existing member.
 */
export type RowState = "pending" | "ready" | "update" | "duplicate" | "invalid" | "skipped";

/** Spelled out in the badge's tooltip, the one place with room for an unambiguous wording. */
export const STATE_LABEL: Record<RowState, string> = {
  pending: "En cours de vérification",
  ready: "Nouveau membre à créer",
  update: "Mise à jour d'un membre existant",
  duplicate: "Doublon dans le fichier",
  invalid: "Ligne invalide",
  skipped: "Ligne ignorée",
};

/** One word per state for the in-table badge; the full wording stays in the badge's tooltip. */
export const STATE_BADGE_LABEL: Record<RowState, string> = {
  pending: "Vérification…",
  ready: "Création",
  update: "Mise à jour",
  duplicate: "Doublon",
  invalid: "Invalide",
  skipped: "Ignorée",
};

/**
 * States offered by the « état » filter, in badge order. `pending` is left out: it is a transient
 * state of the *page* (a validation in flight), not a property of the line, so filtering on it
 * would empty itself as soon as the server answers. The filter reuses the badge wording so the
 * option and the column read the same.
 */
export const FILTER_STATES: RowState[] = ["ready", "update", "duplicate", "invalid", "skipped"];

/** Clé et libellé de la colonne « poste d'affectation » dans le sélecteur de colonnes. Elle
 * s'y range comme une colonne de fiche, mais ne porte pas une valeur du fichier : d'où la
 * clé dédiée, distincte de celles de `FIELD_SPECS`. */
export const POSITION_COLUMN_KEY = "position";
export const POSITION_COLUMN_LABEL = "Poste d'affectation";

/** Explication de la colonne « poste d'affectation », dans l'infobulle de son en-tête. */
export const POSITION_COLUMN_HELP =
  "Crée un mandat sur l'année de mandat en cours avec le poste choisi. « — » ne crée ni ne " +
  "modifie aucun mandat. Un poste du bureau (président, trésorier, secrétaire général) n'a " +
  "qu'un titulaire par an.";

/** Valeur sentinelle du sélecteur de la barre groupée : « retirer le poste des lignes ». */
export const CLEAR_POSITION_VALUE = "__clear__";

/** Une colonne déplaçable du tableau : une colonne de fiche, ou le poste d'affectation. */
export type ImportColumn =
  | { kind: "field"; key: string; field: MemberImportFieldSpec }
  | { kind: "position"; key: typeof POSITION_COLUMN_KEY };

/** The assignable positions grouped by pole: the dropdown reads « pôle → poste ». */
export interface PositionGroup {
  pole: string;
  poleName: string;
  positions: Position[];
}

export function groupByPole(
  positions: Position[],
  poleNameByCode: Map<string, string>,
): PositionGroup[] {
  const groups = new Map<string, PositionGroup>();
  for (const position of positions) {
    const group = groups.get(position.pole) ?? {
      pole: position.pole,
      poleName: poleNameByCode.get(position.pole) ?? position.pole,
      positions: [],
    };
    group.positions.push(position);
    groups.set(position.pole, group);
  }
  // `GET /positions` ne trie que par nom : l'ordre « pôle puis poste » se fait ici, sinon les
  // groupes se rangeaient derrière le premier poste de chaque pôle par ordre alphabétique — et
  // se redistribuaient au moindre renommage.
  const collator = new Intl.Collator("fr", { sensitivity: "base" });
  for (const group of groups.values()) {
    group.positions.sort((a, b) => collator.compare(a.name, b.name));
  }
  return [...groups.values()].sort((a, b) => collator.compare(a.poleName, b.poleName));
}
