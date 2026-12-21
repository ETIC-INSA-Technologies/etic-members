import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, Outlet, RouterProvider, useBlocker } from "react-router-dom";
import { ErreurApi } from "@etic-insa/auth";
import { meApi } from "../api/me";
import { AuthProvider, useAuth } from "../auth/AuthContext";
import { clearToken, getToken, setParkedAccounts, setToken } from "../auth/tokenStorage";
import { startGoogleLogin } from "../auth/googleAuth";
import { SwitchAccountPage } from "./SwitchAccountPage";
import type { MeResponse } from "../types/api";

vi.mock("../api/me", () => ({
  meApi: { get: vi.fn(), getAs: vi.fn(), logout: vi.fn(), updatePreferences: vi.fn() },
}));

vi.mock("../auth/googleAuth", () => ({ startGoogleLogin: vi.fn() }));

const member = (id: string) =>
  ({ member_id: id, account_type: "person", email: `${id}@example.org`, permissions: [] }) as unknown as MeResponse;

function Home() {
  return <div>accueil de {useAuth().me?.member_id}</div>;
}

let confirmLeaving: () => void;
function Form() {
  const blocker = useBlocker(true);
  confirmLeaving = () => blocker.proceed?.();
  return <div>saisie {blocker.state}</div>;
}

/** Les vrais routeur et fournisseur de session : c'est leur enchaînement qui est en jeu. */
function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <AuthProvider>
            <Outlet />
          </AuthProvider>
        ),
        children: [
          { path: "/", element: <Home /> },
          { path: "/form", element: <Form /> },
          { path: "/switch-account", element: <SwitchAccountPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
  return router;
}

const toRole = { state: { memberId: "role" } };

beforeEach(() => {
  vi.mocked(startGoogleLogin).mockReset().mockResolvedValue(undefined);
  localStorage.clear();
  sessionStorage.clear();
  setToken("tok-perso");
  setParkedAccounts([
    { memberId: "role", name: "SI", email: "role@example.org", initials: "S", token: "tok-role", persist: false },
  ]);
  vi.mocked(meApi.get).mockReset().mockImplementation(async () => member(getToken()!.slice(4)));
  vi.mocked(meApi.getAs).mockReset().mockImplementation(async (token) => member(token.slice(4)));
});

afterEach(() => {
  cleanup();
  clearToken();
  setParkedAccounts([]);
});

describe("SwitchAccountPage", () => {
  it("change de compte et repart de son accueil, une seule fois", async () => {
    const router = renderAt("/");
    await screen.findByText("accueil de perso");
    await act(() => router.navigate("/switch-account", toRole));
    expect(await screen.findByText("accueil de role")).toBeInTheDocument();
    expect(getToken()).toBe("tok-role");
    expect(meApi.getAs).toHaveBeenCalledTimes(1);
  });

  it("laisse un formulaire modifié retenir le changement", async () => {
    const router = renderAt("/form");
    await screen.findByText("saisie unblocked");
    await act(() => router.navigate("/switch-account", toRole));
    expect(screen.getByText("saisie blocked")).toBeInTheDocument();
    expect(getToken()).toBe("tok-perso");

    act(() => confirmLeaving());
    expect(await screen.findByText("accueil de role")).toBeInTheDocument();
  });

  it("reconnecte un compte dont la session a expiré, sans laisser la page dans l'historique", async () => {
    vi.mocked(meApi.getAs).mockRejectedValue(new ErreurApi(401, "unauthenticated", "Expirée."));
    const router = renderAt("/");
    await screen.findByText("accueil de perso");
    await act(() => router.navigate("/switch-account", toRole));
    await waitFor(() =>
      expect(startGoogleLogin).toHaveBeenCalledWith(false, null, null, {
        email: "role@example.org",
        replace: true,
      }),
    );
    expect(startGoogleLogin).toHaveBeenCalledTimes(1);
    expect(getToken()).toBe("tok-perso");
  });

  it("dit pourquoi quand l'API ne répond pas, le compte actuel restant en place", async () => {
    vi.mocked(meApi.getAs).mockRejectedValue(new Error("Impossible de contacter l'API."));
    const router = renderAt("/");
    await screen.findByText("accueil de perso");
    await act(() => router.navigate("/switch-account", toRole));
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de contacter l'API.");
    act(() => screen.getByRole("button", { name: "Garder le compte actuel" }).click());
    expect(await screen.findByText("accueil de perso")).toBeInTheDocument();
  });

  it("ouverte sans compte demandé, ramène à l'accueil", async () => {
    renderAt("/switch-account");
    await waitFor(() => expect(screen.getByText("accueil de perso")).toBeInTheDocument());
    expect(meApi.getAs).not.toHaveBeenCalled();
  });
});
