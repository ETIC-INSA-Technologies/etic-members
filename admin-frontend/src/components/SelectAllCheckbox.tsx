interface SelectAllCheckboxProps {
  checked: boolean;
  /** Visually shows the "partial" dash when some — but not all — rows are selected. */
  indeterminate: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
}

/**
 * Header "select all rows" checkbox, the counterpart of `RowCheckbox` (same full-cell hit
 * target). Wraps the one fiddly bit — `indeterminate` can only be set imperatively on the DOM
 * node, not via a React prop (the browser then exposes the box as « mixed »). From the
 * indeterminate state a click selects every row, as in mail clients.
 */
export function SelectAllCheckbox({
  checked,
  indeterminate,
  disabled,
  onChange,
  ariaLabel = "Tout sélectionner",
}: SelectAllCheckboxProps) {
  return (
    <label className="selection-checkbox">
      <input
        type="checkbox"
        name="select-all"
        checked={checked}
        disabled={disabled}
        ref={(el) => {
          if (el) el.indeterminate = indeterminate;
        }}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="sr-only">{ariaLabel}</span>
    </label>
  );
}
