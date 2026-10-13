import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthContext";

/** Which side of the hovered row a dragged column is dropped on. */
export type DropPlace = "before" | "after";

/** Persisted layout: the full column ordering plus which of them are shown. */
export interface ColumnPrefs {
  order: string[];
  visible: string[];
}

function onlyKnownKeys(value: unknown, known: Set<string>): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((k): k is string => typeof k === "string" && known.has(k));
}

function loadPrefs(storageKey: string, allKeys: string[], defaultVisible: string[]): ColumnPrefs {
  const known = new Set(allKeys);
  const fallback: ColumnPrefs = { order: allKeys, visible: defaultVisible };
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    // Legacy shape was a bare array of visible keys, with no custom ordering.
    if (Array.isArray(parsed)) {
      return { order: allKeys, visible: onlyKnownKeys(parsed, known) };
    }
    if (parsed && typeof parsed === "object") {
      const p = parsed as { order?: unknown; visible?: unknown };
      const cleanOrder = onlyKnownKeys(p.order, known);
      // Keys missing from the stored order are columns the member has never seen (added in a
      // later release, or newly offered to them): appended, and shown if they are by default —
      // the stored `visible` predates them, so it cannot have hidden them on purpose.
      const added = allKeys.filter((k) => !cleanOrder.includes(k));
      const order = [...cleanOrder, ...added];
      const visible =
        "visible" in p
          ? [
              ...onlyKnownKeys(p.visible, known),
              ...added.filter((k) => defaultVisible.includes(k)),
            ]
          : defaultVisible;
      return { order, visible };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Show/hide + drag-reorder state for a table's optional columns, persisted in localStorage
 * so each list keeps its own layout across visits. Pair with the {@link ColumnPicker}.
 *
 * The key is namespaced by member id: localStorage is scoped to the *browser*, not to the
 * account, so on a shared machine two people signing in one after the other would otherwise
 * inherit each other's columns.
 */
export function useColumnPrefs(storageKey: string, allKeys: string[], defaultVisible: string[]) {
  const { me } = useAuth();
  // "anon" only occurs before `me` resolves. Those prefs are never written back under a real
  // member's key, because the state is reloaded whenever the key changes (below).
  const scopedKey = `${me?.member_id ?? "anon"}:${storageKey}`;

  const [state, setState] = useState(() => ({
    key: scopedKey,
    prefs: loadPrefs(scopedKey, allKeys, defaultVisible),
  }));

  // Signing in — or switching account without a reload — changes the key: re-read that
  // member's own prefs instead of carrying the previous ones over, and, more importantly,
  // instead of persisting them under the new key. Recomputing during render (rather than in
  // an effect) keeps the very first paint correct.
  if (state.key !== scopedKey) {
    setState({ key: scopedKey, prefs: loadPrefs(scopedKey, allKeys, defaultVisible) });
  }

  const prefs = state.prefs;

  useEffect(() => {
    try {
      localStorage.setItem(scopedKey, JSON.stringify(prefs));
    } catch {
      /* ignore quota / private-mode errors */
    }
  }, [scopedKey, prefs]);

  function updatePrefs(update: (p: ColumnPrefs) => ColumnPrefs) {
    setState((s) => ({ ...s, prefs: update(s.prefs) }));
  }

  function toggle(key: string) {
    updatePrefs((p) => ({
      ...p,
      visible: p.visible.includes(key) ? p.visible.filter((k) => k !== key) : [...p.visible, key],
    }));
  }

  /**
   * Move ``fromKey`` to just before or just after ``toKey`` (drag-and-drop reorder).
   *
   * ``place`` is explicit rather than inferred from the drag direction: the picker draws an
   * insertion line on one side of the hovered row, and the drop must land exactly there.
   */
  function reorder(fromKey: string, toKey: string, place: DropPlace) {
    updatePrefs((p) => {
      if (fromKey === toKey) return p;
      const order = [...p.order];
      const from = order.indexOf(fromKey);
      if (from === -1) return p;
      order.splice(from, 1);
      // Resolve the target *after* the removal, so the index is not off by one when the
      // dragged key sat above the target.
      const to = order.indexOf(toKey);
      if (to === -1) return p;
      order.splice(place === "before" ? to : to + 1, 0, fromKey);
      return { ...p, order };
    });
  }

  return { prefs, toggle, reorder };
}
