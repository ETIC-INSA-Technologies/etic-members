import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useColumnPrefs } from "./useColumnPrefs";

// The hook reads the signed-in member from the auth context; only the id matters here.
const currentMemberId = vi.hoisted(() => ({ value: "member-a" }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ me: { member_id: currentMemberId.value } }),
}));

const ALL_KEYS = ["email", "status", "phone"];
const DEFAULT_VISIBLE = ["email", "status"];

const render = () => renderHook(() => useColumnPrefs("member-columns:person", ALL_KEYS, DEFAULT_VISIBLE));

describe("useColumnPrefs", () => {
  beforeEach(() => {
    localStorage.clear();
    currentMemberId.value = "member-a";
  });

  it("keeps each member's columns separate on a shared browser", () => {
    const first = render();
    act(() => first.result.current.toggle("phone"));
    expect(first.result.current.prefs.visible).toContain("phone");

    // Someone else signs in on the same machine: they get the defaults, not the columns
    // the previous user picked.
    currentMemberId.value = "member-b";
    const second = render();
    expect(second.result.current.prefs.visible).toEqual(DEFAULT_VISIBLE);

    // …and their own change must not leak back to the first member.
    act(() => second.result.current.toggle("status"));
    currentMemberId.value = "member-a";
    expect(render().result.current.prefs.visible).toContain("phone");
    expect(render().result.current.prefs.visible).toContain("status");
  });

  it("restores a member's own columns on a later visit", () => {
    const first = render();
    act(() => first.result.current.toggle("phone"));
    // A fresh mount (new visit) reads the stored prefs back.
    expect(render().result.current.prefs.visible).toContain("phone");
  });

  it("shows a column added after the prefs were saved, when it is visible by default", () => {
    // Saved before « position » existed: the stored `visible` could not have hidden it.
    localStorage.setItem(
      "member-a:member-columns:person",
      JSON.stringify({ order: ["email", "status"], visible: ["email"] }),
    );
    const { result } = renderHook(() =>
      useColumnPrefs("member-columns:person", [...ALL_KEYS, "position"], [...DEFAULT_VISIBLE, "position"]),
    );
    expect(result.current.prefs.order).toEqual(["email", "status", "phone", "position"]);
    // « status » stays hidden (a saved choice); « position » shows (new and visible by default);
    // « phone » stays hidden (new, but hidden by default).
    expect(result.current.prefs.visible).toEqual(["email", "position"]);
  });

  describe("reorder", () => {
    // The picker draws the insertion line on one side of the hovered row, so the drop must
    // land exactly there — in both drag directions.
    it("drops a column before the target", () => {
      const { result } = render();
      act(() => result.current.reorder("phone", "email", "before"));
      expect(result.current.prefs.order).toEqual(["phone", "email", "status"]);
    });

    it("drops a column after the target", () => {
      const { result } = render();
      act(() => result.current.reorder("phone", "email", "after"));
      expect(result.current.prefs.order).toEqual(["email", "phone", "status"]);
    });

    // Dragging downwards: the target's index shifts once the dragged key is pulled out, so
    // this is where an off-by-one would surface.
    it("keeps the target's side when dragging downwards", () => {
      const { result } = render();
      act(() => result.current.reorder("email", "phone", "before"));
      expect(result.current.prefs.order).toEqual(["status", "email", "phone"]);

      act(() => result.current.reorder("email", "phone", "after"));
      expect(result.current.prefs.order).toEqual(["status", "phone", "email"]);
    });
  });
});
