/**
 * Aides au calcul de `modifie` des `FormDialog` : la saisie diffère-t-elle de l'état initial ?
 * On compare comme l'envoi normalise (espaces rognés, vide ≡ absent), jamais avec un drapeau
 * « touché » : revenir à la valeur d'origine rend le formulaire intact.
 */

/** Texte normalisé comme à l'envoi : rogné, `null`/`undefined`/vide ≡ chaîne vide. */
function norm(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/** Deux textes égaux une fois normalisés. */
export function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return norm(a) === norm(b);
}

/** Deux listes de valeurs égales comme ensembles (sans ordre ni doublon). */
export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const value of setA) if (!setB.has(value)) return false;
  return true;
}
