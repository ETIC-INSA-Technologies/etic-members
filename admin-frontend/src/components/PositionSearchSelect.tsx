import { useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { usePoles } from "../hooks/usePoles";
import { usePositions } from "../hooks/usePositions";
import { NO_AUTOFILL } from "../utils/noAutofill";
import type { Position } from "../types/api";

interface PositionSearchSelectProps {
  id: string;
  /** Currently selected position id, or empty string. */
  value: string;
  onChange: (positionId: string) => void;
  placeholder?: string;
  required?: boolean;
}

/** Substring matching, accent- and case-insensitive (same idea as the member search). */
function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/**
 * Type-ahead picker for a position ("poste"). The positions list is small enough to be
 * fully loaded (usePositions), so the search filters client-side on name, code and pole —
 * unlike MemberSearchSelect which must query the server. Used where a native <select>
 * slows bulk entry down, e.g. the handover utility's table.
 */
export function PositionSearchSelect({
  id,
  value,
  onChange,
  placeholder = "Rechercher un poste…",
  required,
}: PositionSearchSelectProps) {
  const positionsQuery = usePositions();
  const polesQuery = usePoles();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const positions = useMemo(() => positionsQuery.data?.items ?? [], [positionsQuery.data]);
  const poleNameByCode = useMemo(
    () => new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name])),
    [polesQuery.data],
  );
  const selected = positions.find((p) => p.id === value) ?? null;

  const suggestions = useMemo(() => {
    if (!open) return [];
    const needle = normalize(query.trim());
    const matches = needle
      ? positions.filter((p) =>
          normalize(`${p.name} ${p.code} ${poleNameByCode.get(p.pole) ?? p.pole}`).includes(
            needle,
          ),
        )
      : positions;
    return matches.slice(0, 8);
  }, [open, query, positions, poleNameByCode]);

  function select(position: Position) {
    onChange(position.id);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const count = suggestions.length;
      if (count > 0) setActiveIndex((prev) => (prev + delta + count) % count);
      return;
    }
    if (e.key === "Enter" && open && suggestions[activeIndex]) {
      e.preventDefault();
      select(suggestions[activeIndex]);
    }
  }

  const inputValue = selected ? selected.name : query;

  return (
    <div className="combobox">
      <input
        id={id}
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        required={required && !selected}
        placeholder={placeholder}
        value={inputValue}
        onChange={(e) => {
          if (selected) onChange("");
          setQuery(e.target.value);
          setActiveIndex(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onKeyDown={handleKeyDown}
        {...NO_AUTOFILL}
      />
      {open ? (
        <ul className="combobox-list" id={listId} role="listbox">
          {suggestions.map((position, index) => (
            <li
              key={position.id}
              role="option"
              aria-selected={index === activeIndex}
              className={`combobox-option${index === activeIndex ? " is-active" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                select(position);
              }}
              onMouseEnter={() => setActiveIndex(index)}
            >
              <span>{position.name}</span>
              <span className="text-muted">
                {poleNameByCode.get(position.pole) ?? position.pole}
              </span>
            </li>
          ))}
          {suggestions.length === 0 ? (
            <li className="combobox-empty text-muted">
              {positionsQuery.isPending ? "Chargement…" : "Aucun poste trouvé."}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
