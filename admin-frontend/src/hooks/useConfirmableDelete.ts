import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ApiError } from "../api/client";

/**
 * A 409 the backend raised only to make the caller acknowledge collateral damage:
 * the same request replayed with `confirm=true` succeeds and cascades. Conflicts
 * without this marker (a pole still used by positions, a position still used by
 * mandates) are hard refusals and must never be offered as "force anyway".
 */
export function isConfirmRequired(error: unknown): error is ApiError {
  return (
    error instanceof ApiError && error.status === 409 && error.details?.confirm_required === true
  );
}

interface ConfirmableDeleteOptions<T> {
  /** Called with `confirm: true` only on a replay after a confirm-required 409. */
  mutationFn: (target: T, confirm: boolean) => Promise<unknown>;
  onSuccess?: () => void;
}

/**
 * Two-stage delete used by every destructive action in the admin UI. The first
 * attempt asks the backend; if it answers "confirm required", `conflict` is set
 * and the next `confirm()` replays the request forcing the cascade. Any other
 * failure surfaces through `error` instead of being swallowed.
 */
export function useConfirmableDelete<T>({ mutationFn, onSuccess }: ConfirmableDeleteOptions<T>) {
  const [conflict, setConflict] = useState<ApiError | null>(null);

  const mutation = useMutation({
    mutationFn: ({ target, confirm }: { target: T; confirm: boolean }) =>
      mutationFn(target, confirm),
    onSuccess: () => {
      setConflict(null);
      onSuccess?.();
    },
    onError: (error) => setConflict(isConfirmRequired(error) ? error : null),
  });

  return {
    confirm: (target: T) => mutation.mutate({ target, confirm: conflict !== null }),
    /** Set once the backend refused a first attempt but allows a forced cascade. */
    conflict,
    /** The raw failure to display; null while a confirm-required conflict is pending,
     *  since that one is rendered as an escalated question rather than an error. */
    error: conflict ? null : mutation.error,
    isPending: mutation.isPending,
    reset: () => {
      setConflict(null);
      mutation.reset();
    },
  };
}
