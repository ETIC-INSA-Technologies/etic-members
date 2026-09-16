import type { ChangeEvent } from "react";

interface RowCheckboxProps {
  checked: boolean;
  /** `extendRange` is true on a shift-click: the page then selects the whole span
   * (see `useRowSelection().toggle`). */
  onToggle: (extendRange: boolean) => void;
  /** Accessible name, e.g. « Sélectionner Alice Martin ». */
  label: string;
  disabled?: boolean;
  /** Tooltip explaining why the row cannot be selected. */
  disabledReason?: string;
}

/**
 * Per-row selection checkbox, to be placed in a `<td className="col-checkbox">`.
 *
 * The label wraps the input and fills the cell, so the whole cell is the hit target (a 13px box
 * alone is a fiddly aim) — and since `isRowActivation` ignores clicks inside a label, a miss by
 * a few pixels toggles the row instead of opening it.
 */
export function RowCheckbox({
  checked,
  onToggle,
  label,
  disabled,
  disabledReason,
}: RowCheckboxProps) {
  // React listens to `click` for a checkbox's onChange, so the native event carries the
  // modifier keys; a keyboard toggle (Space) has none and stays a plain toggle.
  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    const native = e.nativeEvent as Partial<MouseEvent>;
    onToggle(native.shiftKey === true);
  }

  return (
    <label
      className="selection-checkbox"
      title={disabled ? disabledReason : undefined}
      // Shift+mousedown would otherwise extend the page's text selection over every row in
      // between — and a lingering selection makes the next row click refuse to navigate.
      onMouseDown={(e) => {
        if (e.shiftKey) e.preventDefault();
      }}
    >
      <input
        type="checkbox"
        name="select-row"
        checked={checked}
        disabled={disabled}
        onChange={handleChange}
      />
      <span className="sr-only">{label}</span>
    </label>
  );
}
