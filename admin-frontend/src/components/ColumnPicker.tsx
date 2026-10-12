import { useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";
import type { DropPlace } from "../hooks/useColumnPrefs";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss";

interface ColumnPickerProps {
  /** Column keys in their current display order. */
  order: string[];
  /** Subset of `order` currently shown. */
  visible: string[];
  /** Human label for a column key; a key with no label is skipped. */
  labelOf: (key: string) => string | undefined;
  onToggle: (key: string) => void;
  onReorder: (fromKey: string, toKey: string, place: DropPlace) => void;
}

/** Which half of the hovered row the pointer is in — the drop lands on that side. */
function placeFor(e: DragEvent<HTMLElement>): DropPlace {
  const rect = e.currentTarget.getBoundingClientRect();
  return e.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

/**
 * Dropdown listing a table's optional columns: click a row to show/hide it, drag
 * the handle to reorder. Backed by {@link useColumnPrefs}.
 *
 * While dragging, an insertion line is drawn on the edge the column would land on, rather
 * than highlighting the whole hovered row — which left "above or below?" ambiguous.
 *
 * Le panneau se referme comme les menus de l'application : un appui en dehors ou Échap,
 * sans obliger à retrouver le bouton « Colonnes ». Cocher une colonne, en revanche, le
 * laisse ouvert — on en règle rarement une seule.
 */
export function ColumnPicker({ order, visible, labelOf, onToggle, onReorder }: ColumnPickerProps) {
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [over, setOver] = useState<{ key: string; place: DropPlace } | null>(null);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);

  useOutsideDismiss(rootRef, open, () => setOpen(false));

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== "Escape" || !open) return;
    // Arrêtée ici : sur mobile, Échap refermerait aussi le tiroir de navigation (Layout).
    e.stopPropagation();
    setOpen(false);
    summaryRef.current?.focus();
  }

  /**
   * The insertion line for `key`, or null. Hidden when the drop would be a no-op — the two
   * boundaries flanking the dragged row put it right back where it started, and showing a
   * line there would promise a move that never happens.
   */
  function showLineOn(key: string): DropPlace | null {
    if (!dragKey || !over || over.key !== key) return null;
    const from = order.indexOf(dragKey);
    const to = order.indexOf(key);
    if (to === from) return null;
    if (over.place === "before" && to === from + 1) return null;
    if (over.place === "after" && to === from - 1) return null;
    return over.place;
  }

  function endDrag() {
    setDragKey(null);
    setOver(null);
  }

  return (
    <details
      ref={rootRef}
      className="column-picker"
      open={open}
      onKeyDown={onKeyDown}
      // Le navigateur peut aussi basculer le panneau de lui-même (recherche dans la page qui
      // déplie un `details`) : l'état suit, sinon Échap et le clic extérieur cesseraient de
      // le refermer et le prochain clic sur « Colonnes » ne ferait que rattraper l'état.
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      {/* L'ouverture est pilotée par l'état, pas par le comportement natif du `summary` :
          c'est le même état qui referme le panneau sur un appui en dehors ou sur Échap. */}
      <summary
        ref={summaryRef}
        className="btn"
        onClick={(e) => {
          e.preventDefault();
          setOpen((wasOpen) => !wasOpen);
        }}
      >
        Colonnes{visible.length ? ` (${visible.length})` : ""}
      </summary>
      <div className="column-picker-panel">
        <p className="column-picker-hint">Glissez pour réordonner, cochez pour afficher.</p>
        {order.map((key) => {
          const label = labelOf(key);
          if (!label) return null;
          const classes = [
            "column-picker-item",
            dragKey === key ? "is-dragging" : "",
            showLineOn(key) === "before" ? "is-over-before" : "",
            showLineOn(key) === "after" ? "is-over-after" : "",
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
                const place = placeFor(e);
                // The pointer can cross the midpoint without leaving the row, so track the
                // side too — not just which row is hovered.
                if (over?.key !== key || over.place !== place) setOver({ key, place });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragKey) onReorder(dragKey, key, placeFor(e));
                endDrag();
              }}
              onDragEnd={endDrag}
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
