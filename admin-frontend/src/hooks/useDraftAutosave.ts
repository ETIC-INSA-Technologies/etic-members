import { useEffect, useRef } from "react";

/**
 * The « brouillon serveur » autosave shared by the bulk utilities (passation, import CSV).
 *
 * Both pages hold a long preparation that must survive a closed tab or a change of machine,
 * and both save it the same way — which is why the rules live here rather than being
 * restated per page:
 *
 * - **Saved in the background, never watched.** No status indicator: the actions that end
 *   the preparation (« quitter », « enregistrer ») await {@link DraftAutosave.flush} instead,
 *   so the last edits are always on the server before the page is left.
 * - **Debounced and deduplicated.** The payload is serialised and compared to the last one
 *   written: an edit that changes nothing writes nothing.
 * - **A failed autosave stays silent.** The retry happens on the next edit, and the actions
 *   that leave the page save again — those do report the error.
 * - **A tab closed with unsaved edits is warned about** (`beforeunload`).
 *
 * `payload` is the UI state to store, or `null` when there is nothing worth storing yet (no
 * file read, context not loaded): the hook then saves nothing at all.
 */
export interface DraftAutosave {
  /** Write the last edits now if they are not on the server yet; awaits the write. */
  flush: () => Promise<void>;
  /** Drop the debounced save — before a DELETE, which it would otherwise undo. */
  cancel: () => void;
  /** Declare the current payload as being what the server holds (after a commit). */
  markSaved: () => void;
  /** Declare the server state as unknown again (after a reset / « repartir de zéro »). */
  markUnsaved: () => void;
}

export function useDraftAutosave<T>({
  payload,
  save,
  delayMs = 1200,
}: {
  payload: T | null;
  save: (payload: T) => Promise<unknown>;
  delayMs?: number;
}): DraftAutosave {
  const payloadJson = JSON.stringify(payload ?? null);
  const hasPayload = payload !== null;

  const lastSavedRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  // The latest save function, so the debounced write never fires a stale closure (the
  // handover keys its write on the mandate year, the import on the file name).
  const saveRef = useRef(save);
  saveRef.current = save;

  function cancel() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function isDirty(): boolean {
    return hasPayload && payloadJson !== lastSavedRef.current;
  }

  async function flush(): Promise<void> {
    if (!isDirty()) return;
    cancel();
    await saveRef.current(JSON.parse(payloadJson) as T);
    lastSavedRef.current = payloadJson;
  }

  useEffect(() => {
    if (!hasPayload || payloadJson === lastSavedRef.current) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      saveRef
        .current(JSON.parse(payloadJson) as T)
        .then(() => {
          lastSavedRef.current = payloadJson;
        })
        .catch(() => undefined);
    }, delayMs);
    return cancel;
  }, [payloadJson, hasPayload, delayMs]);

  useEffect(() => {
    function beforeUnload(e: BeforeUnloadEvent) {
      if (isDirty()) e.preventDefault();
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadJson, hasPayload]);

  return {
    flush,
    cancel,
    markSaved: () => {
      lastSavedRef.current = payloadJson;
    },
    markUnsaved: () => {
      lastSavedRef.current = null;
    },
  };
}
