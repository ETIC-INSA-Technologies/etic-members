import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "./AuthContext";
import { clearToken } from "./tokenStorage";
import { meApi } from "../api/me";
import type { MeResponse } from "../types/api";

vi.mock("../api/me", () => ({
  meApi: { get: vi.fn(), logout: vi.fn() },
}));

const CHANNEL_NAME = "etic-admin:session";

const ME = { id: 1, permissions: [] } as unknown as MeResponse;

function Probe() {
  const { isLoading, isAuthenticated } = useAuth();
  return <div>{isLoading ? "loading" : isAuthenticated ? "authenticated" : "anonymous"}</div>;
}

function renderAuth() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  clearToken();
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(meApi.get).mockReset();
});

afterEach(() => {
  cleanup();
  clearToken();
});

/**
 * Ce que ce test protège : l'onglet qui démarre **sans jeton** et reçoit la session d'un autre
 * onglet (handshake de tokenStorage). Le chargement se terminait alors nulle part — l'effet de
 * montage ne conclut « non connecté » que si aucun jeton n'est apparu — et `isLoading` restait
 * vrai pour toujours. Toute page qui attend la fin du chargement (ProtectedRoute, /login avec un
 * `resume` SSO) restait bloquée sur « Vérification… » indéfiniment.
 */
describe("AuthProvider — session adoptée d'un autre onglet", () => {
  it("termine le chargement quand un pair fournit le jeton au démarrage", async () => {
    vi.mocked(meApi.get).mockResolvedValue(ME);
    renderAuth();

    const peer = new BroadcastChannel(CHANNEL_NAME);
    peer.postMessage({ type: "token", token: "from-peer", persist: false });

    await waitFor(() => expect(screen.getByText("authenticated")).toBeInTheDocument());
    peer.close();
  });

  it("conclut « non connecté » si le jeton du pair n'est plus valide", async () => {
    vi.mocked(meApi.get).mockRejectedValue(new Error("401"));
    renderAuth();

    const peer = new BroadcastChannel(CHANNEL_NAME);
    peer.postMessage({ type: "token", token: "stale", persist: false });

    await waitFor(() => expect(screen.getByText("anonymous")).toBeInTheDocument());
    peer.close();
  });
});
