/**
 * Derives the snake_case internal code the API expects from a human-typed label.
 *
 * The backend validates every `code` against `^[a-z0-9_]+$` (see `schemas/pole.py`,
 * `schemas/position.py`, `CODE_PATTERN` in `schemas/group.py` & `application.py`), so
 * accents and punctuation must be folded away here or the request is rejected with a 422.
 * `Pôle Événementiel` → `pole_evenementiel`, `Communication & Design` → `communication_design`.
 */
export function toSnakeCode(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}
