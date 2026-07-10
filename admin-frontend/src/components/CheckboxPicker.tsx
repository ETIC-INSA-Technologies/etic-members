import type { ReactNode } from "react";

export interface CheckboxOption {
  /** Value carried in the selection array. */
  key: string;
  label: ReactNode;
}

interface CheckboxPickerProps {
  options: CheckboxOption[];
  selected: string[];
  onToggle: (key: string) => void;
  /** Shown in place of the grid when there is nothing to pick. */
  empty?: string;
}

/**
 * A scrollable grid of checkboxes, for picking a set of codes inside a form
 * (a poste's mandatory groups, a group's permissions, …).
 */
export function CheckboxPicker({ options, selected, onToggle, empty = "Aucun élément disponible." }: CheckboxPickerProps) {
  if (options.length === 0) {
    return (
      <div className="checkbox-picker">
        <span className="text-muted">{empty}</span>
      </div>
    );
  }

  return (
    <div className="checkbox-picker">
      {options.map((option) => (
        <label key={option.key} className="checkbox-row">
          <input
            type="checkbox"
            checked={selected.includes(option.key)}
            onChange={() => onToggle(option.key)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
