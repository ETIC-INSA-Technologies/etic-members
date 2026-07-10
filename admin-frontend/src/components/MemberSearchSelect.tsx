import { useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { useMembers } from "../hooks/useMembers";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { memberDisplayName } from "../utils/memberName";
import { NO_AUTOFILL } from "../utils/noAutofill";
import type { Member } from "../types/api";

interface MemberSearchSelectProps {
  id: string;
  /** Currently selected member, or null. Kept by the caller so it survives a re-render. */
  value: Member | null;
  onChange: (member: Member | null) => void;
  placeholder?: string;
  required?: boolean;
}

/** How many suggestions the server returns — a dropdown nobody scrolls to the end of. */
const SUGGESTION_LIMIT = 4;

/**
 * Type-ahead picker for an active member, searching server-side on name and e-mail.
 *
 * A `<select>` does not scale here: the association has hundreds of members and the native
 * dropdown only matches on a typed prefix. This searches substrings across first name, last
 * name and e-mail, which is what `GET /members?search=` already does for the member list.
 */
export function MemberSearchSelect({
  id,
  value,
  onChange,
  placeholder = "Rechercher un membre…",
  required,
}: MemberSearchSelectProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const debouncedQuery = useDebouncedValue(query);
  // Only fetch while the dropdown is open: a closed picker costs nothing.
  const membersQuery = useMembers({
    search: debouncedQuery || undefined,
    account_type: "person",
    status: "active",
    sort_by: "name",
    sort_dir: "asc",
    limit: SUGGESTION_LIMIT,
    offset: 0,
  });
  const suggestions = open ? (membersQuery.data?.items ?? []) : [];

  function select(member: Member) {
    onChange(member);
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
      // Don't let the caret jump to either end of the input while browsing suggestions.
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
      // The picker lives inside a form: Enter picks a suggestion, it does not submit.
      e.preventDefault();
      select(suggestions[activeIndex]);
    }
  }

  // A chosen member is shown as text in the input; typing anything clears the choice.
  const inputValue = value ? `${memberDisplayName(value)} (${value.email})` : query;

  return (
    <div className="combobox">
      <input
        id={id}
        ref={inputRef}
        // `search`, like every other free-text field in a dialog: it is the type password
        // managers leave alone, on top of the NO_AUTOFILL attributes.
        type="search"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        // The real value is the selected member; keep the browser's own validation honest.
        required={required && !value}
        placeholder={placeholder}
        value={inputValue}
        onChange={(e) => {
          if (value) onChange(null);
          setQuery(e.target.value);
          setActiveIndex(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        // Let a click on an option land before the list unmounts.
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        onKeyDown={handleKeyDown}
        {...NO_AUTOFILL}
      />
      {open ? (
        <ul className="combobox-list" id={listId} role="listbox">
          {suggestions.map((member, index) => (
            <li
              key={member.id}
              role="option"
              aria-selected={index === activeIndex}
              className={`combobox-option${index === activeIndex ? " is-active" : ""}`}
              // mousedown, not click: the input's blur would close the list first.
              onMouseDown={(e) => {
                e.preventDefault();
                select(member);
              }}
              onMouseEnter={() => setActiveIndex(index)}
            >
              <span>{memberDisplayName(member)}</span>
              <span className="text-muted">{member.email}</span>
            </li>
          ))}
          {suggestions.length === 0 ? (
            <li className="combobox-empty text-muted">
              {membersQuery.isPending ? "Recherche…" : "Aucun membre trouvé."}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
