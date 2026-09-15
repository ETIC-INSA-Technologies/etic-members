import type { ReactNode } from "react";

export interface CheckboxOption {
  /** Value carried in the selection array. */
  key: string;
  label: ReactNode;
  /** Locks the box in its current state (e.g. a permission that cannot be revoked). */
  disabled?: boolean;
  /** Native tooltip, typically explaining why the box is disabled. */
  title?: string;
}

interface CheckboxPickerProps {
  options: CheckboxOption[];
  selected: string[];
  onToggle: (key: string) => void;
  /** Shown in place of the grid when there is nothing to pick. */
  empty?: string;
  /** Extra class on the grid, for pickers whose options need another layout. */
  className?: string;
}

/**
 * A scrollable grid of checkboxes, for picking a set of codes inside a form
 * (a poste's mandatory groups, a group's permissions, …).
 */
export function CheckboxPicker({
  options,
  selected,
  onToggle,
  empty = "Aucun élément disponible.",
  className,
}: CheckboxPickerProps) {
  const classes = ["checkbox-picker", className].filter(Boolean).join(" ");
  if (options.length === 0) {
    return (
      <div className={classes}>
        <span className="text-muted">{empty}</span>
      </div>
    );
  }

  return (
    <div className={classes}>
      {options.map((option) => (
        <label key={option.key} className="checkbox-row" title={option.title}>
          <input
            type="checkbox"
            name={option.key}
            checked={selected.includes(option.key)}
            disabled={option.disabled}
            onChange={() => onToggle(option.key)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
