import type { MouseEvent } from "react";

/**
 * True when a click on a clickable table row should trigger its "open" action.
 *
 * Returns false when the click landed on an interactive control (button, link,
 * form field) so those keep their own behaviour, and false while the user is
 * selecting text — which keeps copy-pasting cell values (e.g. an e-mail) easy.
 */
export function isRowActivation(e: MouseEvent): boolean {
  if ((e.target as HTMLElement).closest("button, a, input, select, textarea, label")) {
    return false;
  }
  if (window.getSelection()?.toString()) return false;
  return true;
}
