import { useCallback, useState } from "react";
import type { MouseEvent } from "react";
import { isRowActivation } from "../utils/rowActivation";

/**
 * Single-open accordion state for a table where a row expands into a detail panel.
 *
 * `toggleRow` is the row's `onClick`: it ignores clicks that landed on a control or on
 * a text selection (see {@link isRowActivation}), and collapses the row that is already
 * open. Only one row is expanded at a time.
 */
export function useExpandedRow() {
  const [expanded, setExpanded] = useState<string | null>(null);

  const toggle = useCallback((id: string) => {
    setExpanded((cur) => (cur === id ? null : id));
  }, []);

  const toggleRow = useCallback(
    (e: MouseEvent, id: string) => {
      if (!isRowActivation(e)) return;
      toggle(id);
    },
    [toggle],
  );

  return { expanded, toggle, toggleRow };
}
