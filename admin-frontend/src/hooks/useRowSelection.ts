import { useCallback, useRef, useState } from "react";

/**
 * Multi-row selection state for a table, keyed by a stable string per item.
 *
 * The caller supplies `getKey` (e.g. a row id, or a composite key when rows have
 * no single id). Selection is intentionally scoped to whatever items the caller
 * passes in — a page that paginates server-side clears it on page change, so
 * "select all" only ever means "the rows on screen".
 */
export function useRowSelection<T>(getKey: (item: T) => string) {
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  // Kept in a ref so the returned callbacks stay stable even if `getKey` is an
  // inline arrow (which changes identity every render).
  const getKeyRef = useRef(getKey);
  getKeyRef.current = getKey;

  const isSelected = useCallback(
    (item: T) => selectedKeys.has(getKeyRef.current(item)),
    [selectedKeys],
  );

  // Key of the last row toggled on its own: the anchor a shift-click extends from.
  const anchorRef = useRef<string | null>(null);

  /**
   * Flip one row. Pass `rangeItems` (the rows on screen, in display order) for a shift-click:
   * every row between the anchor — the last row toggled — and this one then takes this row's
   * new state, as in a mail client. Without an anchor in `rangeItems`, it is a plain toggle.
   */
  const toggle = useCallback((item: T, rangeItems?: T[]) => {
    const key = getKeyRef.current(item);
    const anchor = anchorRef.current;
    anchorRef.current = key;
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      const checked = !prev.has(key);
      const keys = rangeItems?.map((i) => getKeyRef.current(i));
      const from = anchor === null || !keys ? -1 : keys.indexOf(anchor);
      const to = keys ? keys.indexOf(key) : -1;
      const span =
        from === -1 || to === -1 ? [key] : keys!.slice(Math.min(from, to), Math.max(from, to) + 1);
      for (const k of span) {
        if (checked) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }, []);

  /** Add or remove a batch of items at once (backs the header "select all" box). */
  const setPageSelection = useCallback((items: T[], checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        const key = getKeyRef.current(item);
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    anchorRef.current = null;
    // Same Set kept when already empty: no re-render for the filter/page resets that call this.
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  /** Drop from the selection every key not among `items` — rows deleted, or no longer
   * selectable. Same Set kept when nothing goes: no re-render for the no-op case. */
  const retain = useCallback((items: T[]) => {
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const kept = new Set(items.map((item) => getKeyRef.current(item)));
      const next = new Set([...prev].filter((key) => kept.has(key)));
      return next.size === prev.size ? prev : next;
    });
  }, []);

  /** All/some flags for a given set of rows, for the header checkbox state. */
  const selectionState = useCallback(
    (items: T[]) => {
      let selected = 0;
      for (const item of items) {
        if (selectedKeys.has(getKeyRef.current(item))) selected += 1;
      }
      return {
        allSelected: items.length > 0 && selected === items.length,
        someSelected: selected > 0,
      };
    },
    [selectedKeys],
  );

  /** The subset of `items` currently selected — the payload for a bulk action. */
  const filterSelected = useCallback(
    (items: T[]) => items.filter((item) => selectedKeys.has(getKeyRef.current(item))),
    [selectedKeys],
  );

  return {
    selectedKeys,
    count: selectedKeys.size,
    isSelected,
    toggle,
    setPageSelection,
    clear,
    retain,
    selectionState,
    filterSelected,
  };
}
