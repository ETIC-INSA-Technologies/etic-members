import type { ThemePreference } from "../types/api";

/**
 * Copie locale du dernier thème appliqué dans ce navigateur. La source de vérité est le compte
 * (`me.preferences.theme`, `PATCH /me/preferences`) ; cette copie ne sert qu'à peindre la
 * **première** image dans le bon thème, avant que `/me` ne réponde — elle est relue par
 * `public/theme-boot.js`, qui doit donc garder la même clé.
 */
export const THEME_STORAGE_KEY = "etic-theme";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["light", "system", "dark"];

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

/**
 * Peint le thème : `data-theme` sur `<html>` pour forcer clair ou sombre, attribut retiré pour
 * `system` — le CSS suit alors `prefers-color-scheme` (voir le haut de `index.css`).
 */
export function applyTheme(theme: ThemePreference): void {
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

/** Applique le thème et le mémorise pour le prochain chargement de page. */
export function applyAndRememberTheme(theme: ThemePreference): void {
  applyTheme(theme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Stockage indisponible (navigation privée stricte) : seul le premier rendu en pâtit.
  }
}
