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
});
