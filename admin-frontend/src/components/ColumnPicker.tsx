import { useState } from "react";

interface ColumnPickerProps {
  /** Column keys in their current display order. */
  order: string[];
  /** Subset of `order` currently shown. */
  visible: string[];
  /** Human label for a column key; a key with no label is skipped. */
  labelOf: (key: string) => string | undefined;
  onToggle: (key: string) => void;
  onReorder: (fromKey: string, toKey: string) => void;
}

/**
 * Dropdown listing a table's optional columns: click a row to show/hide it, drag
 * the handle to reorder. Backed by {@link useColumnPrefs}.
 */
export function ColumnPicker({ order, visible, labelOf, onToggle, onReorder }: ColumnPickerProps) {
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  return (
    <details className="column-picker">
      <summary className="btn">Colonnes{visible.length ? ` (${visible.length})` : ""}</summary>
      <div className="column-picker-panel">
        <p className="column-picker-hint">Glissez pour réordonner, cochez pour afficher.</p>
        {order.map((key) => {
          const label = labelOf(key);
          if (!label) return null;
          const classes = [
            "column-picker-item",
            dragKey === key ? "is-dragging" : "",
            overKey === key && dragKey && dragKey !== key ? "is-over" : "",
          ]
            .filter(Boolean)
            .join(" ");
          const isVisible = visible.includes(key);
          return (
            <div
              key={key}
              className={classes}
              role="checkbox"
              aria-checked={isVisible}
              tabIndex={0}
              onClick={() => onToggle(key)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  onToggle(key);
                }
              }}
              draggable
              onDragStart={(e) => {
                setDragKey(key);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (overKey !== key) setOverKey(key);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragKey) onReorder(dragKey, key);
                setDragKey(null);
                setOverKey(null);
              }}
              onDragEnd={() => {
                setDragKey(null);
                setOverKey(null);
              }}
            >
              <span className="column-picker-handle" aria-hidden="true">
                ⠿
              </span>
              <span className="column-picker-label">
                <label className="column-picker-checkbox">
                  <input type="checkbox" name="column-visible" checked={isVisible} readOnly tabIndex={-1} aria-hidden="true" />
                </label>
                {label}
              </span>
            </div>
          );
        })}
      </div>
    </details>
  );
}
