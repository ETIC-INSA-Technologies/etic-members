import { useEffect, useState } from "react";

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
      // Append keys missing from the stored order (e.g. a column added in a later release).
      const order = [...cleanOrder, ...allKeys.filter((k) => !cleanOrder.includes(k))];
      const visible = "visible" in p ? onlyKnownKeys(p.visible, known) : defaultVisible;
      return { order, visible };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Show/hide + drag-reorder state for a table's optional columns, persisted in
 * localStorage under `storageKey` so each list keeps its own layout across visits.
 * Pair with the {@link ColumnPicker} component.
 */
export function useColumnPrefs(storageKey: string, allKeys: string[], defaultVisible: string[]) {
  const [prefs, setPrefs] = useState<ColumnPrefs>(() =>
    loadPrefs(storageKey, allKeys, defaultVisible),
  );

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs));
    } catch {
      /* ignore quota / private-mode errors */
    }
  }, [storageKey, prefs]);

  function toggle(key: string) {
    setPrefs((p) => ({
      ...p,
      visible: p.visible.includes(key) ? p.visible.filter((k) => k !== key) : [...p.visible, key],
    }));
  }

  /** Move ``fromKey`` so it sits where ``toKey`` currently is (drag-and-drop reorder). */
  function reorder(fromKey: string, toKey: string) {
    setPrefs((p) => {
      if (fromKey === toKey) return p;
      const order = [...p.order];
      const from = order.indexOf(fromKey);
      const to = order.indexOf(toKey);
      if (from === -1 || to === -1) return p;
      order.splice(from, 1);
      order.splice(to, 0, fromKey);
      return { ...p, order };
    });
  }

  return { prefs, toggle, reorder };
}
