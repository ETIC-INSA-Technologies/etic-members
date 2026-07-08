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

  const toggle = useCallback((item: T) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      const key = getKeyRef.current(item);
      if (next.has(key)) next.delete(key);
      else next.add(key);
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

  const clear = useCallback(() => setSelectedKeys(new Set()), []);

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
    selectionState,
    filterSelected,
  };
}
