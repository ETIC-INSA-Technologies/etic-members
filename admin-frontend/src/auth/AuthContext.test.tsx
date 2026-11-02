import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { usePersistedState } from "@etic-insa/ui";
import { AuthProvider, useAuth } from "./AuthContext";
import { clearToken, setToken } from "./tokenStorage";
import { meApi } from "../api/me";
import { signalerNonAuthentifie } from "@etic-insa/auth";
import type { MeResponse, ThemePreference } from "../types/api";

/** Clé de la copie locale du thème, celle d'@etic-insa/ui (`useThemeApplique`, `theme-boot.js`),
 *  que la bibliothèque n'exporte pas. */
const THEME_STORAGE_KEY = "etic-theme";

vi.mock("../api/me", () => ({
  meApi: { get: vi.fn(), logout: vi.fn(), updatePreferences: vi.fn() },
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
  vi.mocked(meApi.updatePreferences).mockReset();
  document.documentElement.classList.remove("dark");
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

function meWithTheme(theme: ThemePreference): MeResponse {
  return { id: 1, permissions: [], preferences: { theme } } as unknown as MeResponse;
}

let themeControl: { setTheme: (theme: ThemePreference) => Promise<void> };

function ThemeProbe() {
  const { me, setTheme } = useAuth();
  themeControl = { setTheme };
  return <div>{me ? `theme:${me.preferences.theme}` : "no-me"}</div>;
}

function renderWithSession(me: MeResponse) {
  vi.mocked(meApi.get).mockResolvedValue(me);
  setToken("session");
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <ThemeProbe />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

/** Le thème peint : la classe `dark` d'@etic-insa/ui (le système des tests est clair). */
const dataTheme = () => (document.documentElement.classList.contains("dark") ? "dark" : "light");

describe("AuthProvider — thème du compte", () => {
  it("applique le thème du compte dès le chargement et le mémorise pour le prochain rendu", async () => {
    renderWithSession(meWithTheme("dark"));

    await waitFor(() => expect(dataTheme()).toBe("dark"));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("« système » suit prefers-color-scheme", async () => {
    document.documentElement.classList.add("dark");
    renderWithSession(meWithTheme("system"));

    await waitFor(() => expect(dataTheme()).toBe("light"));
  });

  it("peint le nouveau thème aussitôt et l'enregistre sur le compte", async () => {
    let resolve: (me: MeResponse) => void = () => {};
    vi.mocked(meApi.updatePreferences).mockReturnValue(new Promise((r) => (resolve = r)));
    renderWithSession(meWithTheme("light"));
    await screen.findByText("theme:light");

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = themeControl.setTheme("dark");
    });
    // Avant la réponse du serveur.
    await waitFor(() => expect(dataTheme()).toBe("dark"));
    expect(meApi.updatePreferences).toHaveBeenCalledWith({ theme: "dark" });

    await act(async () => {
      resolve(meWithTheme("dark"));
      await pending;
    });
    expect(screen.getByText("theme:dark")).toBeInTheDocument();
  });

  it("rétablit le thème précédent si l'enregistrement échoue", async () => {
    vi.mocked(meApi.updatePreferences).mockRejectedValue(new Error("500"));
    renderWithSession(meWithTheme("light"));
    await screen.findByText("theme:light");

    await act(async () => {
      await expect(themeControl.setTheme("dark")).rejects.toThrow("500");
    });

    expect(screen.getByText("theme:light")).toBeInTheDocument();
    expect(dataTheme()).toBe("light");
  });

  it("s'aligne sur un changement de thème fait dans un autre onglet", async () => {
    renderWithSession(meWithTheme("light"));
    await screen.findByText("theme:light");

    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: THEME_STORAGE_KEY, newValue: "dark" }));
    });

    await screen.findByText("theme:dark");
    expect(dataTheme()).toBe("dark");
    expect(meApi.updatePreferences).not.toHaveBeenCalled();
  });
});

function LoginProbe() {
  const location = useLocation();
  return <div>login{location.search}</div>;
}

/**
 * Ce que ce test protège : la reconnexion **dans le même onglet** après une expiration, avec retour
 * sur la page d'origine. Avant, la seule issue ouvrait un nouvel onglet, qui se retrouvait en double
 * de celui-ci.
 */
describe("AuthProvider — session expirée", () => {
  it("se reconnecte dans cet onglet via /login?next=<la page>, fenêtre masquée sur le login", async () => {
    vi.mocked(meApi.get).mockResolvedValue(ME);
    setToken("session");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/members/12?tab=groups"]}>
          <AuthProvider>
            <Routes>
              <Route path="/members/:id" element={<Probe />} />
              <Route path="/login" element={<LoginProbe />} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("authenticated");

    act(() => {
      signalerNonAuthentifie();
    });
    fireEvent.click(await screen.findByRole("button", { name: "Se reconnecter" }));

    expect(screen.getByText(`login?next=${encodeURIComponent("/members/12?tab=groups")}`)).toBeInTheDocument();
    expect(screen.queryByText("Session expirée")).not.toBeInTheDocument();
  });
});

function PersistedProbe() {
  const { me } = useAuth();
  const [valeur, setValeur] = usePersistedState("filtre", "actif");
  return (
    <button type="button" onClick={() => setValeur("alumni")}>
      {me ? `réglage:${valeur}` : "no-me"}
    </button>
  );
}

/**
 * Les réglages gardés dans le navigateur (colonnes, filtres) sont rangés par membre : sur un poste
 * partagé, la personne suivante ne reprend pas ceux de la précédente.
 */
describe("AuthProvider — réglages du navigateur par membre", () => {
  it("range un réglage sous l'identifiant du membre connecté", async () => {
    vi.mocked(meApi.get).mockResolvedValue({
      ...ME,
      member_id: "membre-a",
    } as unknown as MeResponse);
    setToken("session");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <PersistedProbe />
        </AuthProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "réglage:actif" }));

    await waitFor(() => expect(localStorage.getItem("membre-a:filtre")).toBe('"alumni"'));
    expect(localStorage.getItem("anon:filtre")).toBeNull();
  });
});
