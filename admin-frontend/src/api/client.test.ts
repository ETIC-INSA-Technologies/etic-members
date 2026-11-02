import { ErreurApi, EVENEMENT_NON_AUTHENTIFIE } from "@etic-insa/auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToken, getToken } from "../auth/tokenStorage";
import { api, chemin, DELAI_APPEL_LONG_MS } from "./client";
import { membersApi } from "./members";
import { systemApi } from "./system";

vi.mock("../auth/tokenStorage", () => ({ getToken: vi.fn(), clearToken: vi.fn() }));

const fetchMock = vi.fn();

beforeEach(() => {
  // Une réponse neuve par appel : un corps ne se lit qu'une fois.
  fetchMock.mockReset().mockImplementation(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(getToken).mockReset().mockReturnValue("jeton-de-test");
  vi.mocked(clearToken).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function appel(): [string, RequestInit] {
  return fetchMock.mock.calls[0] as [string, RequestInit];
}

/** Ce que ce test protège : l'API est Bearer seulement, le jeton vient de `tokenStorage`. */
describe("api — jeton", () => {
  it("envoie le jeton de tokenStorage en Bearer, lu à chaque requête", async () => {
    await api.get("/me");
    vi.mocked(getToken).mockReturnValue("jeton-suivant");
    await api.get("/me");
    expect(new Headers(appel()[1].headers).get("Authorization")).toBe("Bearer jeton-de-test");
    const [, second] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(new Headers(second.headers).get("Authorization")).toBe("Bearer jeton-suivant");
  });

  it("n'envoie aucun en-tête Authorization sans jeton", async () => {
    vi.mocked(getToken).mockReturnValue(null);
    await api.get("/me");
    expect(new Headers(appel()[1].headers).has("Authorization")).toBe(false);
  });

  it("refuse une redirection au lieu d'y emmener le jeton", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 307, headers: { Location: "/api/v1/me/" } }),
    );
    const err = await api.get("/me").catch((e: unknown) => e);
    expect(appel()[1].redirect).toBe("manual");
    expect(err).toBeInstanceOf(ErreurApi);
    expect((err as ErreurApi).code).toBe("redirection_refusee");
  });
});

/**
 * Ce que ce test protège : la fenêtre « Session expirée » (AuthContext écoute
 * EVENEMENT_NON_AUTHENTIFIE).
 */
describe("api — 401", () => {
  it("oublie le jeton et émet EVENEMENT_NON_AUTHENTIFIE, puis lève l'erreur de l'enveloppe", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: "unauthenticated", message: "Session expirée.", details: null } },
        { status: 401 },
      ),
    );
    const ecouteur = vi.fn();
    window.addEventListener(EVENEMENT_NON_AUTHENTIFIE, ecouteur);
    const err = await api.get("/me").catch((e: unknown) => e);
    window.removeEventListener(EVENEMENT_NON_AUTHENTIFIE, ecouteur);

    expect(clearToken).toHaveBeenCalledTimes(1);
    expect(ecouteur).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(ErreurApi);
    expect((err as ErreurApi).status).toBe(401);
    expect((err as ErreurApi).message).toBe("Session expirée.");
  });

  it("ne touche pas au jeton sur une autre erreur", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: "forbidden", message: "Permission refusée", details: null } },
        { status: 403 },
      ),
    );
    const err = await api.get("/me").catch((e: unknown) => e);
    expect(clearToken).not.toHaveBeenCalled();
    expect((err as ErreurApi).code).toBe("forbidden");
    expect((err as ErreurApi).message).toBe("Permission refusée");
  });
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
    const [url, init] = appel();
    expect(url).toBe("http://localhost:8000/api/v1/auth/sso/session");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
  });

  it("ne passe aucune politique de cookie par défaut", async () => {
    await api.get("/me");
    expect(appel()[1].credentials).toBeUndefined();
  });
});

describe("api — requêtes et réponses", () => {
  it("omet les valeurs vides de la chaîne de requête", async () => {
    await api.get("/members", { query: { search: "", group: null, status: undefined, limit: 25 } });
    expect(appel()[0]).toBe("http://localhost:8000/api/v1/members?limit=25");
  });

  it("envoie un FormData tel quel, sans Content-Type JSON", async () => {
    const form = new FormData();
    form.append("file", new Blob(["x"]), "photo.webp");
    await api.post("/members/m1/photo", form);
    const [, init] = appel();
    expect(init.body).toBe(form);
    expect(new Headers(init.headers).has("Content-Type")).toBe(false);
  });

  it("rend null pour une réponse vide (204)", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api.delete("/members/m1")).resolves.toBeNull();
  });

  it("lit un fichier désigné par sa chaîne de requête (aperçu de l'inventaire)", async () => {
    fetchMock.mockResolvedValue(new Response("x", { headers: { "Content-Type": "image/webp" } }));
    await systemApi.readStorageFile("photo", "m 1");
    expect(appel()[0]).toBe(
      "http://localhost:8000/api/v1/system/storage/file?kind=photo&member_id=m+1",
    );
  });

  it("traduit un échec du fetch en ErreurApi réseau (status 0)", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const err = await api.get("/me").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ErreurApi);
    expect((err as ErreurApi).status).toBe(0);
    expect((err as ErreurApi).code).toBe("network_error");
  });
});

/**
 * Ce que ce test protège : un identifiant venu de l'adresse (`/members/a%20b` → `useParams` =
 * « a b ») atteint le serveur, qui répond 404, au lieu d'une `TypeError` du client.
 */
describe("chemin — segments encodés", () => {
  it("encode chaque valeur comme un segment, le gabarit restant tel quel", () => {
    expect(chemin`/groups/${"a b"}/permissions/${"x/y?z#t"}`).toBe(
      "/groups/a%20b/permissions/x%2Fy%3Fz%23t",
    );
  });

  it("un id avec espace donne l'ErreurApi du serveur, pas une TypeError", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code: "not_found", message: "Membre introuvable.", details: null } },
        { status: 404 },
      ),
    );
    const err = await membersApi.get("a b").catch((e: unknown) => e);
    expect(appel()[0]).toBe("http://localhost:8000/api/v1/members/a%20b");
    expect(err).toBeInstanceOf(ErreurApi);
    expect((err as ErreurApi).status).toBe(404);
  });
});

/** Ce que ce test protège : les écritures longues ne sont pas abandonnées à 30 s. */
describe("apiLong — délai", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Une requête qui ne répond jamais : seul l'abandon par le délai la termine.
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function codeApres(appelEnCours: Promise<unknown>, ms: number): Promise<string | null> {
    let code: string | null = null;
    void appelEnCours.catch((e: unknown) => {
      code = (e as ErreurApi).code;
    });
    await vi.advanceTimersByTimeAsync(ms);
    return code;
  }

  it("api abandonne à 30 s", async () => {
    expect(await codeApres(api.get("/me"), 30_000)).toBe("delai_depasse");
  });

  it("apiLong tient au-delà de 30 s et abandonne à DELAI_APPEL_LONG_MS", async () => {
    const enCours = membersApi.bulkRemove(["m1"]);
    expect(await codeApres(enCours, 30_000)).toBeNull();
    expect(await codeApres(enCours, DELAI_APPEL_LONG_MS - 30_000)).toBe("delai_depasse");
  });
});
