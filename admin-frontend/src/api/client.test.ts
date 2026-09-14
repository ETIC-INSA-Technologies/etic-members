import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./client";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Ce que ce test protège : le cookie SSO. L'API est Bearer-only et le `fetch` par défaut
 * n'envoie ni ne stocke de cookie cross-origin ; les trois appels qui posent ou effacent le
 * cookie doivent passer `credentials: "include"`, et les autres rien.
 */
describe("api — credentials", () => {
  it("transmet credentials au fetch quand on le demande", async () => {
    await api.post("/auth/sso/session", undefined, { credentials: "include" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8000/api/v1/auth/sso/session");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
  });

  it("ne passe aucune politique de cookie par défaut", async () => {
    await api.get("/me");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBeUndefined();
  });

  it("traduit un échec du fetch en ApiError réseau (status 0)", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const err = await api.get("/me").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(0);
    expect((err as ApiError).code).toBe("network_error");
  });
});
