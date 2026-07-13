import { useCallback, useEffect, useRef, useState } from "react";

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
 * - **Sérialisées.** C'est la règle qui manquait, et le bug qu'elle corrige était le pire du
 *   dossier : deux écritures en vol en même temps arrivent dans l'ordre du réseau, pas dans
 *   celui des frappes. Un gros brouillon (500 lignes) part à t+1,2 s et met trois secondes ;
 *   la correction suivante part à t+2,6 s et arrive la première ; l'ancienne écrase la neuve
 *   et le brouillon **revient en arrière** — exactement le travail que le brouillon serveur
 *   existe pour ne pas perdre. Les écritures passent donc par une file (une seule en vol à la
 *   fois), et une écriture rendue caduque par une plus récente déjà en attente est simplement
 *   sautée : l'état du brouillon est un instantané complet, seul le dernier compte.
 * - **Verrou optimiste.** Chaque écriture porte la `version` lue au chargement (ou renvoyée par
 *   la précédente). Le serveur répond 409 `draft_conflict` si quelqu'un d'autre a écrit
 *   entre-temps : la sérialisation est ce qui rend cette version fiable côté client.
 * - **A failed autosave is reported, not swallowed.** {@link DraftAutosave.error} porte le
 *   dernier échec, et {@link DraftAutosave.retry} le rejoue. Un 401 (session expirée) fait
 *   justement échouer l'écriture qui aurait sauvé la mise : l'avaler en silence, c'était perdre
 *   le travail sans un mot.
 * - **A tab closed with unsaved edits is warned about** (`beforeunload`).
 *
 * `payload` is the UI state to store, or `null` when there is nothing worth storing yet (no
 * file read, context not loaded): the hook then saves nothing at all.
 */
export interface DraftAutosave {
  /** Write the last edits now if they are not on the server yet; awaits the write **and** any
   *  write already in flight — sans quoi le commit émettrait une seconde écriture concurrente. */
  flush: () => Promise<void>;
  /** Des frappes ne sont pas encore sur le serveur (debounce en attente, ou écriture échouée). */
  isDirty: () => boolean;
  /** Drop the debounced save — before a DELETE, which it would otherwise undo. */
  cancel: () => void;
  /** Declare the current payload as being what the server holds (after a commit). */
  markSaved: () => void;
  /** Declare the server state as unknown again (after a reset / « repartir de zéro »). */
  markUnsaved: () => void;
  /** Aligne la version locale sur celle du serveur (brouillon chargé, supprimé, ou conflit résolu). */
  setVersion: (version: number) => void;
  /** Dernier échec d'écriture de fond ; `null` tant que tout passe. */
  error: unknown;
  /** Rejoue l'écriture en attente (bouton « Réessayer », après une reconnexion par exemple). */
  retry: () => Promise<void>;
}

export interface DraftAutosaveOptions<T> {
  payload: T | null;
  /**
   * Écrit le brouillon et renvoie la **nouvelle** version renvoyée par le serveur.
   * `version` est celle que le client croit à jour : le serveur la refuse (409) si elle a bougé.
   */
  save: (payload: T, version: number) => Promise<number>;
  delayMs?: number;
  /** Version du brouillon vide : aucun brouillon connu côté serveur. */
  initialVersion?: number;
}

export function useDraftAutosave<T>({
  payload,
  save,
  delayMs = 1200,
  initialVersion = 0,
}: DraftAutosaveOptions<T>): DraftAutosave {
  const payloadJson = JSON.stringify(payload ?? null);
  const hasPayload = payload !== null;

  const lastSavedRef = useRef<string | null>(null);
  const versionRef = useRef(initialVersion);
  const timerRef = useRef<number | null>(null);
  // The latest save function, so the debounced write never fires a stale closure (the
  // handover keys its write on the mandate year, the import on the file name).
  const saveRef = useRef(save);
  saveRef.current = save;

  // La file d'écritures : `chainRef` est la promesse de la dernière écriture émise, `seqRef` le
  // numéro de la dernière émise. Une écriture qui, arrivée son tour, n'est plus la dernière est
  // périmée — on la saute plutôt que de l'envoyer pour rien.
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const seqRef = useRef(0);
  // Le payload émis mais pas encore confirmé : ce que « Réessayer » doit rejouer.
  const pendingRef = useRef<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const enqueue = useCallback((json: string): Promise<void> => {
    const seq = (seqRef.current += 1);
    pendingRef.current = json;
    const run = chainRef.current.then(async () => {
      if (seq !== seqRef.current) return; // rendue caduque par une écriture plus récente
      if (json === lastSavedRef.current) return; // déjà sur le serveur, à l'octet près
      try {
        versionRef.current = await saveRef.current(JSON.parse(json) as T, versionRef.current);
        lastSavedRef.current = json;
        pendingRef.current = null;
        setError(null);
      } catch (err) {
        setError(err);
        throw err;
      }
    });
    // La chaîne, elle, ne doit jamais rester rejetée : un échec bloquerait toutes les
    // écritures suivantes, y compris le flush du « quitter ».
    chainRef.current = run.catch(() => undefined);
    return run;
  }, []);

  const isDirty = useCallback(
    () => hasPayload && payloadJson !== lastSavedRef.current,
    [hasPayload, payloadJson],
  );

  const flush = useCallback(async () => {
    cancel();
    if (!hasPayload) {
      await chainRef.current; // rien à écrire, mais on attend ce qui est déjà parti
      return;
    }
    await enqueue(payloadJson);
  }, [cancel, enqueue, hasPayload, payloadJson]);

  const retry = useCallback(async () => {
    const json = pendingRef.current;
    if (json === null) return;
    await enqueue(json);
  }, [enqueue]);

  useEffect(() => {
    if (!hasPayload || payloadJson === lastSavedRef.current) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      // L'échec est déjà retenu dans `error` : ce `catch` n'est là que pour ne pas laisser
      // une promesse rejetée sans gestionnaire.
      enqueue(payloadJson).catch(() => undefined);
    }, delayMs);
    return cancel;
  }, [payloadJson, hasPayload, delayMs, cancel, enqueue]);

  useEffect(() => {
    function beforeUnload(e: BeforeUnloadEvent) {
      if (isDirty()) e.preventDefault();
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [isDirty]);

  return {
    flush,
    isDirty,
    cancel,
    error,
    retry,
    markSaved: () => {
      lastSavedRef.current = payloadJson;
      pendingRef.current = null;
    },
    markUnsaved: () => {
      lastSavedRef.current = null;
    },
    setVersion: (version: number) => {
      versionRef.current = version;
    },
  };
}
