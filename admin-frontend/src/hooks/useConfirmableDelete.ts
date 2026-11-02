import { useCallback, useMemo, useRef, useState } from "react";
import { ErreurApi } from "@etic-insa/auth";

/**
 * A 409 the backend raised only to make the caller acknowledge collateral damage:
 * the same request replayed with `confirm=true` succeeds and cascades. Conflicts
 * without this marker (a pole still used by positions, a position still used by
 * mandates) are hard refusals and must never be offered as "force anyway".
 */
export function isConfirmRequired(error: unknown): error is ErreurApi {
  return (
    error instanceof ErreurApi && error.status === 409 && error.details?.confirm_required === true
  );
}

/**
 * La même suppression en deux temps, pour les dialogues d'@etic-insa/ui (`ConfirmDialog`,
 * `DeleteButton`), qui attendent une action par promesse : `run` lève l'erreur à afficher, ou
 * renvoie `false` au premier « confirmation requise » — le dialogue reste alors ouvert, et la
 * page change sa question d'après `conflict`. Le second appel force la cascade. `reset` à la
 * fermeture du dialogue.
 */
export function useConfirmableDeleteAction<T>(
  mutationFn: (target: T, confirm: boolean) => Promise<unknown>,
) {
  const [conflict, setConflict] = useState<ErreurApi | null>(null);
  // `reset` et `run` stables : une page peut les passer à des lignes mémorisées (contexte).
  const latest = useRef({ mutationFn, conflict });
  latest.current = { mutationFn, conflict };
  const reset = useCallback(() => setConflict(null), []);
  const run = useCallback(async (target: T): Promise<false | void> => {
    const { mutationFn: remove, conflict: pending } = latest.current;
    try {
      await remove(target, pending !== null);
    } catch (error) {
      if (pending || !isConfirmRequired(error)) throw error;
      setConflict(error);
      return false;
    }
    setConflict(null);
  }, []);
  return useMemo(() => ({ conflict, reset, run }), [conflict, reset, run]);
}

export type ConfirmableDeleteAction<T> = ReturnType<typeof useConfirmableDeleteAction<T>>;
