import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftAutosave } from "./useDraftAutosave";

/**
 * Ce que ces tests protègent : le brouillon serveur ne doit **jamais** revenir en arrière.
 *
 * Le serveur simulé ci-dessous écrit dans l'ordre d'*arrivée* des requêtes — comme le vrai. Les
 * tests contrôlent donc explicitement quand chaque écriture « arrive » (`settle()`), ce qui est
 * précisément le levier qui faisait perdre son travail à l'admin : deux écritures en vol, la
 * plus ancienne arrivée en dernier, et le serveur conservait l'état le plus ancien.
 */

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Payload {
  text: string;
}

interface Call {
  payload: Payload;
  version: number;
  /** L'écriture « arrive » au serveur : il l'applique et renvoie la nouvelle version. */
  settle: () => void;
  fail: (error: unknown) => void;
}

function createServer() {
  const server = { payload: null as Payload | null, version: 0 };
  const calls: Call[] = [];

  const save = vi.fn((payload: Payload, version: number) => {
    const d = deferred<number>();
    calls.push({
      payload,
      version,
      settle: () => {
        server.payload = payload;
        server.version = version + 1;
        d.resolve(server.version);
      },
      fail: (error) => d.reject(error),
    });
    return d.promise;
  });

  return { server, calls, save };
}

/** Laisse les microtâches (chaînes de promesses) se dérouler. */
async function settleMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function tick(ms = 1200) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

function renderAutosave(save: (payload: Payload, version: number) => Promise<number>) {
  return renderHook(
    ({ payload }: { payload: Payload | null }) => useDraftAutosave<Payload>({ payload, save }),
    { initialProps: { payload: null as Payload | null } },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  // Sans nettoyage explicite (les globals vitest sont désactivés), les hooks des tests
  // précédents restent montés — et leur écouteur `beforeunload` avec eux.
  cleanup();
  vi.useRealTimers();
});

describe("useDraftAutosave", () => {
  it("n'écrit rien tant qu'il n'y a pas de payload, puis écrit après le debounce", async () => {
    const { save, calls, server } = createServer();
    const { rerender } = renderAutosave(save);

    await tick();
    expect(save).not.toHaveBeenCalled();

    rerender({ payload: { text: "A" } });
    await tick(1199);
    expect(save).not.toHaveBeenCalled(); // toujours dans la fenêtre de debounce

    await tick(1);
    expect(save).toHaveBeenCalledTimes(1);
    calls[0].settle();
    await settleMicrotasks();
    expect(server.payload).toEqual({ text: "A" });
  });

  it("ne réécrit pas un payload identique", async () => {
    const { save, calls } = createServer();
    const { rerender } = renderAutosave(save);

    rerender({ payload: { text: "A" } });
    await tick();
    calls[0].settle();
    await settleMicrotasks();

    // Même contenu, nouvel objet : la comparaison se fait sur la sérialisation.
    rerender({ payload: { text: "A" } });
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
  });

  // --- LE bug : deux écritures concurrentes, réponse hors séquence -------------------------
  it("sérialise les écritures : une écriture lente ne peut pas être doublée par la suivante", async () => {
    const { save, calls, server } = createServer();
    const { rerender } = renderAutosave(save);

    // t+0 : le gros brouillon part (lent : il ne « arrive » pas encore).
    rerender({ payload: { text: "P1" } });
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
    expect(calls[0].payload).toEqual({ text: "P1" });

    // t+1,4 s : la correction suivante. Avant le correctif, elle partait immédiatement, arrivait
    // avant P1, et P1 écrasait P2 en arrivant. Ici, elle attend son tour : une seule en vol.
    rerender({ payload: { text: "P2" } });
    await tick();
    expect(save).toHaveBeenCalledTimes(1);

    // P1 arrive enfin. P2 ne part qu'alors — et avec la version renvoyée par P1.
    calls[0].settle();
    await settleMicrotasks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(calls[1].payload).toEqual({ text: "P2" });
    expect(calls[1].version).toBe(1);

    calls[1].settle();
    await settleMicrotasks();

    // Le serveur conserve l'état le PLUS RÉCENT. C'est tout l'objet du correctif.
    expect(server.payload).toEqual({ text: "P2" });
    expect(server.version).toBe(2);
  });

  it("applique lastSaved à la réponse de la dernière écriture, pas à celle d'une écriture périmée", async () => {
    const { save, calls, server } = createServer();
    const { result, rerender } = renderAutosave(save);

    rerender({ payload: { text: "P1" } });
    await tick();

    // Deux frappes pendant que P1 est en vol : P2 devient caduque avant même d'être émise.
    rerender({ payload: { text: "P2" } });
    await tick();
    rerender({ payload: { text: "P3" } });
    await tick();
    expect(save).toHaveBeenCalledTimes(1); // rien d'autre n'est parti

    calls[0].settle();
    await settleMicrotasks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(calls[1].payload).toEqual({ text: "P3" }); // P2 sautée : seul le dernier état compte
    calls[1].settle();
    await settleMicrotasks();

    expect(server.payload).toEqual({ text: "P3" });

    // Et le hook se sait à jour sur P3 (et non sur P1) : un flush n'émet aucune écriture de plus.
    await act(async () => {
      await result.current.flush();
    });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("flush() attend l'écriture en vol au lieu d'en émettre une seconde du même payload", async () => {
    const { save, calls, server } = createServer();
    const { result, rerender } = renderAutosave(save);

    rerender({ payload: { text: "P1" } });
    await tick();
    expect(save).toHaveBeenCalledTimes(1);

    // Chemin du commit : flush() alors que P1 est encore en vol. Avant le correctif, `isDirty()`
    // était encore vrai (lastSaved pas à jour) et flush envoyait une SECONDE écriture concurrente.
    let done = false;
    let flushed: Promise<void>;
    await act(async () => {
      flushed = result.current.flush().then(() => {
        done = true;
      });
      await Promise.resolve();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(done).toBe(false); // flush attend vraiment

    calls[0].settle();
    await act(async () => {
      await flushed!;
    });
    expect(done).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(server.payload).toEqual({ text: "P1" });
  });

  it("flush() écrit les dernières frappes encore dans la fenêtre de debounce", async () => {
    const { save, calls, server } = createServer();
    const { result, rerender } = renderAutosave(save);

    rerender({ payload: { text: "dernière correction" } });
    // Pas de tick : le debounce n'a pas encore expiré.
    expect(save).not.toHaveBeenCalled();

    const flushed = act(async () => {
      const promise = result.current.flush();
      await Promise.resolve();
      calls[0].settle();
      await promise;
    });
    await flushed;

    expect(save).toHaveBeenCalledTimes(1);
    expect(server.payload).toEqual({ text: "dernière correction" });

    // Et le debounce annulé ne repart pas derrière.
    await tick();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("cancel() annule l'écriture débouncée (avant un DELETE, qu'elle défairait)", async () => {
    const { save } = createServer();
    const { result, rerender } = renderAutosave(save);

    rerender({ payload: { text: "A" } });
    act(() => result.current.cancel());
    await tick();
    expect(save).not.toHaveBeenCalled();
  });

  it("porte la version du verrou optimiste, puis celle que le serveur renvoie", async () => {
    const { save, calls } = createServer();
    const { result, rerender } = renderAutosave(save);

    // Brouillon existant, lu en version 7.
    act(() => result.current.setVersion(7));
    rerender({ payload: { text: "A" } });
    await tick();
    expect(calls[0].version).toBe(7);
    calls[0].settle();
    await settleMicrotasks();

    rerender({ payload: { text: "B" } });
    await tick();
    expect(calls[1].version).toBe(8); // la nouvelle version renvoyée par le PUT
  });

  it("expose l'échec d'une écriture de fond (401, 409…) au lieu de l'avaler, et sait le rejouer", async () => {
    const { save, calls, server } = createServer();
    const { result, rerender } = renderAutosave(save);

    rerender({ payload: { text: "A" } });
    await tick();
    calls[0].fail(new Error("401"));
    await settleMicrotasks();

    expect(result.current.error).toBeInstanceOf(Error);

    // Après une reconnexion : « Réessayer » rejoue l'écriture en attente…
    await act(async () => {
      const retried = result.current.retry();
      await Promise.resolve();
      calls[1].settle();
      await retried;
    });
    expect(server.payload).toEqual({ text: "A" });
    expect(result.current.error).toBeNull();

    // …et un échec n'a pas cassé la file : les écritures suivantes passent toujours.
    rerender({ payload: { text: "B" } });
    await tick();
    calls[2].settle();
    await settleMicrotasks();
    expect(server.payload).toEqual({ text: "B" });
  });

  it("isDirty() dit ce qui n'est pas encore sur le serveur (c'est ce qui retient la navigation)", async () => {
    const { save, calls } = createServer();
    const { result, rerender } = renderAutosave(save);

    expect(result.current.isDirty()).toBe(false); // pas de payload : rien à écrire

    rerender({ payload: { text: "A" } });
    expect(result.current.isDirty()).toBe(true); // frappé, encore dans la fenêtre de debounce

    await tick();
    calls[0].settle();
    await settleMicrotasks();
    expect(result.current.isDirty()).toBe(false);

    // Une écriture échouée laisse la page « sale » : rien ne doit laisser croire au contraire.
    rerender({ payload: { text: "B" } });
    await tick();
    calls[1].fail(new Error("401"));
    await settleMicrotasks();
    expect(result.current.isDirty()).toBe(true);
  });

  it("prévient à la fermeture de l'onglet tant que des modifications ne sont pas écrites", async () => {
    const { save, calls } = createServer();
    const { rerender } = renderAutosave(save);

    rerender({ payload: { text: "A" } });
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);

    await tick();
    calls[0].settle();
    await settleMicrotasks();

    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
  });
});
