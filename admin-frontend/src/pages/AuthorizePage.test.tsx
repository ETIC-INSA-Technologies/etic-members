import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AuthorizePage } from "./AuthorizePage";
import { ssoApi } from "../api/sso";
import { registerAuthorizeAttempt } from "../utils/ssoLoopGuard";

vi.mock("../api/sso", () => ({ ssoApi: { authorize: vi.fn() } }));

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    me: { id: 1, permissions: [], profile: null },
    isAuthenticated: true,
    isLoading: false,
    hasPermission: () => false,
  }),
}));

const LINK =
  "/authorize?app=eticdocs" +
  "&redirect_uri=https%3A%2F%2Fdocs.etic-insa.com%2Fapi%2Fv1%2Fauth%2Fcallback" +
  "&state=nNgh6s0Yj64qy0TNXUT8AWrvPMdi6lPzwZEUKaTROf8";

beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(ssoApi.authorize).mockReset();
  window.history.replaceState({}, "", LINK);
});

afterEach(cleanup);

function renderPage() {
  return render(
    <MemoryRouter>
      <AuthorizePage />
    </MemoryRouter>,
  );
}

/**
 * Ce que ces tests protègent : le satellite qui **renvoie le navigateur ici** au lieu d'ouvrir
 * sa session (son `/api` non routé vers le backend, par exemple). Le va-et-vient repartait à
 * chaque tour, sans fin et sans rien afficher d'autre que « Vérification… » — la panne était
 * chez le satellite, mais tout ce qu'on en voyait était une page d'ETIC Members qui ne
 * finissait pas.
 */
describe("AuthorizePage — garde anti-boucle", () => {
  it("mine un code au premier passage", async () => {
    vi.mocked(ssoApi.authorize).mockReturnValue(new Promise(() => {})); // jamais résolu : pas de redirection en test
    renderPage();

    await waitFor(() => expect(ssoApi.authorize).toHaveBeenCalledTimes(1));
    expect(ssoApi.authorize).toHaveBeenCalledWith({
      app_code: "eticdocs",
      redirect_uri: "https://docs.etic-insa.com/api/v1/auth/callback",
      state: "nNgh6s0Yj64qy0TNXUT8AWrvPMdi6lPzwZEUKaTROf8",
    });
  });

  it("s'arrête et désigne l'application après des retours en rafale", async () => {
    registerAuthorizeAttempt("eticdocs");
    registerAuthorizeAttempt("eticdocs");
    renderPage();

    expect(await screen.findByText(/Redirections en boucle/)).toBeInTheDocument();
    expect(screen.getByText(/eticdocs/)).toBeInTheDocument();
    expect(ssoApi.authorize).not.toHaveBeenCalled();
    expect(screen.queryByText("Vérification…")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retour à ETIC Members/ })).toBeInTheDocument();
  });
});
