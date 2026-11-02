import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErreurApi } from "@etic-insa/auth";
import { ssoApi } from "../api/sso";
import { continueAfterLogin, resumeSso } from "./ssoResumeNavigation";

vi.mock("../api/sso", () => ({ ssoApi: { establishSession: vi.fn() } }));

const RESUME = "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs";

const replace = vi.fn();
const assign = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  vi.mocked(ssoApi.establishSession).mockReset().mockResolvedValue(undefined);
  replace.mockReset();
  assign.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, replace, assign },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

describe("resumeSso", () => {
  it("établit le cookie puis remplace l'entrée d'historique", async () => {
    await resumeSso(RESUME);
    expect(ssoApi.establishSession).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(RESUME);
    expect(assign).not.toHaveBeenCalled();
  });

  it("navigue quand même si le cookie ne peut pas être posé (401)", async () => {
    vi.mocked(ssoApi.establishSession).mockRejectedValue(
      new ErreurApi(401, "unauthorized", "Session invalide", null),
    );
    await resumeSso(RESUME);
    expect(replace).toHaveBeenCalledWith(RESUME);
  });

  it("n'établit rien avec establish:false", async () => {
    await resumeSso(RESUME, { establish: false });
    expect(ssoApi.establishSession).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(RESUME);
  });

  it("utilise assign sur demande", async () => {
    await resumeSso(RESUME, { replace: false });
    expect(assign).toHaveBeenCalledWith(RESUME);
    expect(replace).not.toHaveBeenCalled();
  });

  it("reste sur place et rejette sur une erreur réseau, puis laisse réessayer", async () => {
    const offline = new ErreurApi(0, "network_error", "Impossible de contacter l'API.", null);
    vi.mocked(ssoApi.establishSession).mockRejectedValueOnce(offline);
    await expect(resumeSso(RESUME)).rejects.toBe(offline);
    expect(replace).not.toHaveBeenCalled();

    // Rien n'est retenu : la tentative suivante repart normalement.
    await resumeSso(RESUME);
    expect(replace).toHaveBeenCalledWith(RESUME);
  });

  it.each([
    ["délai dépassé", new ErreurApi(0, "delai_depasse", "Le serveur n'a pas répondu à temps.")],
    ["réponse non JSON (proxy)", new ErreurApi(200, "reponse_non_json", "Page HTML reçue.")],
  ])("reste sur place et rejette quand l'API est hors d'atteinte : %s", async (_cas, erreur) => {
    vi.mocked(ssoApi.establishSession).mockRejectedValueOnce(erreur);
    await expect(resumeSso(RESUME)).rejects.toBe(erreur);
    expect(replace).not.toHaveBeenCalled();
  });

  it("navigue quand même sur une redirection refusée : l'API a répondu", async () => {
    vi.mocked(ssoApi.establishSession).mockRejectedValue(
      new ErreurApi(0, "redirection_refusee", "Redirection non suivie."),
    );
    await resumeSso(RESUME);
    expect(replace).toHaveBeenCalledWith(RESUME);
  });

  it("repart à chaque appel après un succès (retour arrière servi par le bfcache)", async () => {
    await resumeSso(RESUME);
    await resumeSso(RESUME);
    expect(replace).toHaveBeenCalledTimes(2);
  });
});

describe("continueAfterLogin", () => {
  it("reprend le SSO quand il y a une URL de reprise", async () => {
    const navigate = vi.fn();
    await continueAfterLogin(RESUME, navigate, { establish: false });
    expect(replace).toHaveBeenCalledWith(RESUME);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("va à l'accueil sinon, en remplaçant l'entrée d'historique", async () => {
    const navigate = vi.fn();
    await continueAfterLogin(null, navigate);
    expect(navigate).toHaveBeenCalledWith("/", { replace: true });
    expect(ssoApi.establishSession).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});
