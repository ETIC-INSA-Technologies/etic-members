import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ErreurApi } from "@etic-insa/auth";
import { useConfirmableDeleteAction } from "./useConfirmableDelete";

const confirmRequired = () =>
  new ErreurApi(409, "conflict", "Des membres sont encore associés à ce groupe.", {
    member_count: 3,
    confirm_required: true,
  });

/** A hard refusal: no `confirm_required`, so replaying with confirm=true must never be offered. */
const hardConflict = () =>
  new ErreurApi(409, "conflict", "Ce pôle est utilisé par des postes.", { positions_count: 2 });

function render(mutationFn: (target: string, confirm: boolean) => Promise<unknown>) {
  return renderHook(() => useConfirmableDeleteAction<string>(mutationFn));
}

describe("useConfirmableDeleteAction", () => {
  it("deletes without confirm when the backend accepts the first attempt", async () => {
    const mutationFn = vi.fn().mockResolvedValue(undefined);
    const { result } = render(mutationFn);

    let outcome: false | void = false;
    await act(async () => {
      outcome = await result.current.run("group-1");
    });

    expect(outcome).toBeUndefined();
    expect(mutationFn).toHaveBeenCalledWith("group-1", false);
    expect(result.current.conflict).toBeNull();
  });

  it("answers false on a confirm-required 409, then replays with confirm=true", async () => {
    const mutationFn = vi
      .fn()
      .mockImplementation((_target: string, confirm: boolean) =>
        confirm ? Promise.resolve(undefined) : Promise.reject(confirmRequired()),
      );
    const { result } = render(mutationFn);

    let first: false | void = undefined;
    await act(async () => {
      first = await result.current.run("group-1");
    });
    // The dialog stays open, its question escalated from `conflict`.
    expect(first).toBe(false);
    expect(result.current.conflict?.details?.member_count).toBe(3);

    let second: false | void = false;
    await act(async () => {
      second = await result.current.run("group-1");
    });
    expect(second).toBeUndefined();
    expect(mutationFn).toHaveBeenLastCalledWith("group-1", true);
    expect(result.current.conflict).toBeNull();
  });

  it("throws any other failure and never offers to force it", async () => {
    const mutationFn = vi.fn().mockRejectedValue(hardConflict());
    const { result } = render(mutationFn);

    await act(async () => {
      await expect(result.current.run("pole-1")).rejects.toMatchObject({ status: 409 });
    });
    expect(result.current.conflict).toBeNull();

    // Retrying still asks without confirm: the cascade is not the caller's to force.
    await act(async () => {
      await expect(result.current.run("pole-1")).rejects.toBeInstanceOf(ErreurApi);
    });
    expect(mutationFn).toHaveBeenCalledTimes(2);
    expect(mutationFn).toHaveBeenLastCalledWith("pole-1", false);
  });

  it("clears a pending escalation on reset, so reopening asks again first", async () => {
    const mutationFn = vi.fn().mockRejectedValue(confirmRequired());
    const { result } = render(mutationFn);

    await act(async () => {
      await result.current.run("group-1");
    });
    expect(result.current.conflict).not.toBeNull();

    act(() => result.current.reset());
    expect(result.current.conflict).toBeNull();

    await act(async () => {
      await result.current.run("group-1");
    });
    expect(mutationFn).toHaveBeenLastCalledWith("group-1", false);
  });

  it("keeps run and reset stable across renders", async () => {
    const { result, rerender } = render(vi.fn().mockRejectedValue(confirmRequired()));
    const { run, reset } = result.current;
    await act(async () => {
      await result.current.run("group-1");
    });
    rerender();
    expect(result.current.run).toBe(run);
    expect(result.current.reset).toBe(reset);
  });
});
