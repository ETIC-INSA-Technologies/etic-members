import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/client";
import { useConfirmableDelete } from "./useConfirmableDelete";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const confirmRequired = () =>
  new ApiError(409, "conflict", "Des membres sont encore associés à ce groupe.", {
    member_count: 3,
    confirm_required: true,
  });

/** A hard refusal: no `confirm_required`, so replaying with confirm=true must never be offered. */
const hardConflict = () =>
  new ApiError(409, "conflict", "Ce pôle est utilisé par des postes.", { positions_count: 2 });

function render(mutationFn: (target: string, confirm: boolean) => Promise<unknown>) {
  const onSuccess = vi.fn();
  const hook = renderHook(() => useConfirmableDelete<string>({ mutationFn, onSuccess }), {
    wrapper,
  });
  return { ...hook, onSuccess };
}

describe("useConfirmableDelete", () => {
  it("deletes without confirm when the backend accepts the first attempt", async () => {
    const mutationFn = vi.fn().mockResolvedValue(undefined);
    const { result, onSuccess } = render(mutationFn);

    result.current.confirm("group-1");

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(mutationFn).toHaveBeenCalledWith("group-1", false);
    expect(result.current.conflict).toBeNull();
  });

  it("escalates a confirm-required 409 and replays the delete with confirm=true", async () => {
    const mutationFn = vi
      .fn()
      .mockImplementation((_target: string, confirm: boolean) =>
        confirm ? Promise.resolve(undefined) : Promise.reject(confirmRequired()),
      );
    const { result, onSuccess } = render(mutationFn);

    result.current.confirm("group-1");

    // The conflict is surfaced as an escalation, not as a raw error banner.
    await waitFor(() => expect(result.current.conflict).not.toBeNull());
    expect(result.current.conflict?.details?.member_count).toBe(3);
    expect(result.current.error).toBeNull();
    expect(onSuccess).not.toHaveBeenCalled();

    result.current.confirm("group-1");

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(mutationFn).toHaveBeenLastCalledWith("group-1", true);
    expect(result.current.conflict).toBeNull();
  });

  it("surfaces a hard conflict as an error and never offers to force it", async () => {
    const mutationFn = vi.fn().mockRejectedValue(hardConflict());
    const { result } = render(mutationFn);

    result.current.confirm("pole-1");

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.conflict).toBeNull();

    // Retrying still asks without confirm: the cascade is not the caller's to force.
    result.current.confirm("pole-1");
    await waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(2));
    expect(mutationFn).toHaveBeenLastCalledWith("pole-1", false);
  });

  it("clears a pending escalation on reset, so reopening asks again first", async () => {
    const mutationFn = vi.fn().mockRejectedValue(confirmRequired());
    const { result } = render(mutationFn);

    result.current.confirm("group-1");
    await waitFor(() => expect(result.current.conflict).not.toBeNull());

    result.current.reset();
    await waitFor(() => expect(result.current.conflict).toBeNull());

    result.current.confirm("group-1");
    await waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(2));
    expect(mutationFn).toHaveBeenLastCalledWith("group-1", false);
  });
});
