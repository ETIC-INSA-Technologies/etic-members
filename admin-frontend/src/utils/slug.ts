/**
 * Derives the snake_case internal code the API expects from a human-typed label.
 *
 * The backend validates every `code` against `^[a-z0-9_]+$` (see `schemas/pole.py`,
 * `schemas/position.py`, `CODE_PATTERN` in `schemas/group.py` & `application.py`), so
 * accents and punctuation must be folded away here or the request is rejected with a 422.
 * `Pôle Événementiel` → `pole_evenementiel`, `Communication & Design` → `communication_design`.
 */
export function toSnakeCode(name: string): string {
  return toSnakeCodeInput(name).replace(/_+$/, "");
}

/**
 * Variante de saisie, appliqu\u00e9e \u00e0 chaque frappe d'un champ \u00ab Code \u00bb : elle garde un `_` final,
 * sans quoi le s\u00e9parateur tap\u00e9 (`_`, `-`, espace\u2026) serait effac\u00e9 aussit\u00f4t et `pole_x` ne
 * pourrait s'\u00e9crire qu'en collant. Repasser la valeur dans `toSnakeCode` \u00e0 l'envoi.
 */
export function toSnakeCodeInput(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+/, "");
}
