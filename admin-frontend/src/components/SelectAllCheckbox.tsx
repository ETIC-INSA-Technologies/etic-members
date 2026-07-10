import { useId } from "react";

interface SelectAllCheckboxProps {
  checked: boolean;
  /** Visually shows the "partial" dash when some — but not all — rows are selected. */
  indeterminate: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
}

/**
 * Header "select all rows" checkbox. Wraps the one fiddly bit — `indeterminate`
 * can only be set imperatively on the DOM node, not via a React prop.
 */
export function SelectAllCheckbox({
  checked,
  indeterminate,
  disabled,
  onChange,
  ariaLabel = "Tout sélectionner",
}: SelectAllCheckboxProps) {
  const inputId = useId();
  return (
    <>
      <label className="sr-only" htmlFor={inputId}>
        {ariaLabel}
      </label>
      <input
        id={inputId}
        type="checkbox"
        name="select-all"
        checked={checked}
        disabled={disabled}
        ref={(el) => {
          if (el) el.indeterminate = indeterminate;
        }}
        onChange={(e) => onChange(e.target.checked)}
      />
    </>
  );
}
