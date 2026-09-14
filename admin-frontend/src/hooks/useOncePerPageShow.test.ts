import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useOncePerPageShow } from "./useOncePerPageShow";

function firePageShow(persisted: boolean) {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: persisted });
  act(() => {
    window.dispatchEvent(event);
  });
}

describe("useOncePerPageShow", () => {
  it("ne laisse passer qu'un appel (double exécution d'effet sous StrictMode)", () => {
    const { result } = renderHook(() => useOncePerPageShow());
    expect(result.current()).toBe(true);
    expect(result.current()).toBe(false);
  });

  it("se réarme quand la page est restaurée depuis le bfcache", () => {
    const { result } = renderHook(() => useOncePerPageShow());
    const first = result.current;
    expect(first()).toBe(true);

    firePageShow(true);
    expect(result.current).not.toBe(first);
    expect(result.current()).toBe(true);
    expect(result.current()).toBe(false);
  });

  it("ignore un pageshow ordinaire (chargement initial)", () => {
    const { result } = renderHook(() => useOncePerPageShow());
    const first = result.current;
    expect(first()).toBe(true);
    firePageShow(false);
    expect(result.current).toBe(first);
    expect(result.current()).toBe(false);
  });
});
