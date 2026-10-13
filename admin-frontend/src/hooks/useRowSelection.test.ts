import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useRowSelection } from "./useRowSelection";

type Row = { id: string; name: string };

const rows: Row[] = [
  { id: "a", name: "Alice" },
  { id: "b", name: "Bob" },
  { id: "c", name: "Carol" },
];

function render() {
  return renderHook(() => useRowSelection<Row>((row) => row.id));
}

describe("useRowSelection", () => {
  it("starts empty", () => {
    const { result } = render();
    expect(result.current.count).toBe(0);
    expect(result.current.isSelected(rows[0])).toBe(false);
    expect(result.current.filterSelected(rows)).toEqual([]);
  });

  it("toggle selects then deselects the same row", () => {
    const { result } = render();

    act(() => result.current.toggle(rows[0]));
    expect(result.current.isSelected(rows[0])).toBe(true);
    expect(result.current.count).toBe(1);

    act(() => result.current.toggle(rows[0]));
    expect(result.current.isSelected(rows[0])).toBe(false);
    expect(result.current.count).toBe(0);
  });

  it("setPageSelection adds and removes a whole page at once", () => {
    const { result } = render();

    act(() => result.current.setPageSelection(rows, true));
    expect(result.current.count).toBe(3);

    act(() => result.current.setPageSelection(rows, false));
    expect(result.current.count).toBe(0);
  });

  it("selectionState drives the header checkbox: none, indeterminate, all", () => {
    const { result } = render();
    expect(result.current.selectionState(rows)).toEqual({
      allSelected: false,
      someSelected: false,
    });

    act(() => result.current.toggle(rows[1]));
    expect(result.current.selectionState(rows)).toEqual({
      allSelected: false,
      someSelected: true,
    });

    act(() => result.current.setPageSelection(rows, true));
    expect(result.current.selectionState(rows)).toEqual({
      allSelected: true,
      someSelected: true,
    });
  });

  it("retain drops the keys of rows that are gone, and nothing else", () => {
    const { result } = render();
    act(() => result.current.setPageSelection(rows, true));
    act(() => result.current.retain([rows[0], rows[2]]));
    expect(result.current.filterSelected(rows)).toEqual([rows[0], rows[2]]);

    // Nothing to drop: the very same Set, so no re-render.
    const before = result.current.selectedKeys;
    act(() => result.current.retain(rows));
    expect(result.current.selectedKeys).toBe(before);
  });

  it("an empty page is never 'all selected'", () => {
    const { result } = render();
    // Guards the `items.length > 0` clause: an empty table must not render a
    // checked "select all" box.
    expect(result.current.selectionState([])).toEqual({
      allSelected: false,
      someSelected: false,
    });
  });

  it("filterSelected returns the bulk-action payload, in page order", () => {
    const { result } = render();

    act(() => result.current.toggle(rows[2]));
    act(() => result.current.toggle(rows[0]));

    expect(result.current.filterSelected(rows)).toEqual([rows[0], rows[2]]);
  });

  it("clear drops every selection", () => {
    const { result } = render();

    act(() => result.current.setPageSelection(rows, true));
    act(() => result.current.clear());

    expect(result.current.count).toBe(0);
    expect(result.current.selectionState(rows).someSelected).toBe(false);
  });

  it("keys selected off-page survive until cleared, and count them", () => {
    const { result } = render();
    const nextPage: Row[] = [{ id: "d", name: "Dave" }];

    act(() => result.current.setPageSelection(rows, true));
    // The header box for a fresh page reads unselected, but the earlier rows are
    // still in the payload — `count` is global, `selectionState` is per-page.
    expect(result.current.selectionState(nextPage).someSelected).toBe(false);
    expect(result.current.count).toBe(3);
  });

  it("survives a getKey identity change across renders", () => {
    // `getKey` is stored in a ref precisely so an inline arrow does not reset the
    // callbacks; re-rendering must not lose the selection.
    const { result, rerender } = renderHook(() => useRowSelection<Row>((row) => row.id));

    act(() => result.current.toggle(rows[0]));
    rerender();

    expect(result.current.isSelected(rows[0])).toBe(true);
  });

  it("shift-toggle extends from the anchor to the clicked row", () => {
    const { result } = render();
    const five: Row[] = [...rows, { id: "d", name: "Dave" }, { id: "e", name: "Eve" }];

    act(() => result.current.toggle(five[1]));
    act(() => result.current.toggle(five[3], five));
    expect(result.current.filterSelected(five).map((r) => r.id)).toEqual(["b", "c", "d"]);

    // Upwards too, and the range takes the clicked row's new state: here, unchecked.
    act(() => result.current.toggle(five[2]));
    act(() => result.current.toggle(five[0], five));
    // Anchor "c" was just unchecked; clicking "a" (unselected) checks a..c.
    expect(result.current.filterSelected(five).map((r) => r.id)).toEqual(["a", "b", "c", "d"]);

    act(() => result.current.toggle(five[3], five));
    // Anchor is now "a"; "d" is selected so the range a..d gets unchecked.
    expect(result.current.filterSelected(five).map((r) => r.id)).toEqual([]);
  });

  it("shift-toggle without an anchor on screen is a plain toggle", () => {
    const { result } = render();
    act(() => result.current.toggle(rows[2], rows));
    expect(result.current.filterSelected(rows)).toEqual([rows[2]]);

    // `clear` forgets the anchor as well.
    act(() => result.current.clear());
    act(() => result.current.toggle(rows[0], rows));
    expect(result.current.filterSelected(rows)).toEqual([rows[0]]);
  });
});
