import type { ReactNode } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  /**
   * Extra class on the selected segment, so it can take the colour of the row state it
   * produces (`is-keep` → vert, `is-leave` → orange…). The button and the line it
   * governs then always tell the same story.
   */
  activeClass?: string;
}

interface SegmentedControlProps<T extends string> {
  value: T | null;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  disabled?: boolean;
}

/**
 * A row of joined buttons acting as one exclusive choice — the in-table alternative to a
 * `<select>` when there are two or three options and the decision must be readable at a
 * glance. Shared by the handover utility (« Conserver / Changer / Départ ») and the CSV
 * import (« Créer / Mettre à jour »).
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
}: SegmentedControlProps<T>) {
  return (
    <div className="seg" role="group" aria-label={ariaLabel}>
      {options.map((option) => {
        const active = value === option.value;
        const classes = [
          "seg-btn",
          active ? "is-active" : "",
          active && option.activeClass ? option.activeClass : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <button
            key={option.value}
            type="button"
            className={classes}
            title={option.title}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
