import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { usePersistedState } from "@etic-insa/ui";
import { AccountSessionExpiredError, AuthProvider, useAuth } from "./AuthContext";
import { clearToken, getToken, setParkedAccounts, setToken } from "./tokenStorage";
import { meApi } from "../api/me";
import { ssoApi } from "../api/sso";
import { ErreurApi, signalerNonAuthentifie } from "@etic-insa/auth";
import type { MeResponse, ThemePreference } from "../types/api";

/** Clé de la copie locale du thème, celle d'@etic-insa/ui (`useThemeApplique`, `theme-boot.js`),
 *  que la bibliothèque n'exporte pas. */
const THEME_STORAGE_KEY = "etic-theme";

vi.mock("../api/me", () => ({
  meApi: {
    get: vi.fn(),
    getAs: vi.fn(),
    logout: vi.fn(),
    logoutAllAs: vi.fn(),
    updatePreferences: vi.fn(),
  },
}));
vi.mock("../api/sso", () => ({
  ssoApi: { establishSession: vi.fn(), establishSessionAs: vi.fn() },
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
  setParkedAccounts([]);
  sessionStorage.clear();
  localStorage.clear();
  vi.mocked(meApi.get).mockReset();
  vi.mocked(meApi.getAs).mockReset();
  vi.mocked(meApi.logout).mockReset().mockResolvedValue(undefined);
  vi.mocked(meApi.logoutAllAs).mockReset().mockResolvedValue(undefined);
  vi.mocked(ssoApi.establishSession).mockReset().mockResolvedValue(undefined);
  vi.mocked(ssoApi.establishSessionAs).mockReset().mockResolvedValue(undefined);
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

/** Deux comptes connus du faux serveur, reconnus à leur jeton. */
const ACCOUNTS: Record<string, MeResponse> = {
  "tok-perso": {
    member_id: "perso",
    account_type: "person",
    email: "ada@example.org",
    permissions: [],
    profile: { first_name: "Ada", last_name: "Lovelace" },
  } as unknown as MeResponse,
  "tok-role": {
    member_id: "role",
    account_type: "functional",
    email: "si@example.org",
    permissions: [],
    profile: { role: "Responsable SI" },
  } as unknown as MeResponse,
};

let account: ReturnType<typeof useAuth>;
let mounts = 0;

function AccountsProbe() {
  account = useAuth();
  // Compte les montages de la « page » : une saisie en cours disparaît avec elle.
  useState(() => (mounts += 1));
  return <div>{account.me ? `actif:${account.me.email}` : "aucun"}</div>;
}

async function renderAccounts(queryClient = new QueryClient()) {
  const answer = async (token: string | null) => {
    const me = token ? ACCOUNTS[token] : undefined;
    if (!me) throw new ErreurApi(401, "unauthorized", "Session expirée.");
    return me;
  };
  vi.mocked(meApi.get).mockImplementation(() => answer(getToken()));
  vi.mocked(meApi.getAs).mockImplementation(answer);
  mounts = 0;
  render(
    <QueryClientProvider client={queryClient}>
      {/* La fenêtre « Session expirée » lit l'adresse. */}
      <MemoryRouter>
        <AuthProvider>
          <AccountsProbe />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(account.isLoading).toBe(false));
}

describe("AuthProvider — plusieurs comptes connectés", () => {
  it("garde le premier compte quand un second se connecte, puis revient au premier", async () => {
    setToken("tok-perso", { persist: true });
    await renderAccounts();
    await act(async () => void (await account.loginWithToken("tok-role")));
    expect(screen.getByText("actif:si@example.org")).toBeInTheDocument();
    expect(account.otherAccounts.map((a) => a.name)).toEqual(["Ada Lovelace"]);

    await act(() => account.switchAccount("perso"));
    expect(screen.getByText("actif:ada@example.org")).toBeInTheDocument();
    expect(account.otherAccounts.map((a) => a.name)).toEqual(["Responsable SI"]);
    // Chacun garde son « Rester connecté ».
    expect(localStorage.getItem("etic_admin_token")).toBe("tok-perso");
    expect(account.otherAccounts[0].persist).toBe(false);
  });

  it("n'efface rien de la session en cours quand l'ajout échoue", async () => {
    setToken("tok-perso");
    await renderAccounts();
    await act(() => expect(account.loginWithToken("inconnu")).rejects.toThrow("Session expirée."));
    expect(screen.getByText("actif:ada@example.org")).toBeInTheDocument();
    expect(getToken()).toBe("tok-perso");
  });

  it("n'oublie pas le compte connecté quand une panne empêche de le relire", async () => {
    await renderAccounts();
    setToken("tok-perso");
    vi.mocked(meApi.getAs).mockRejectedValueOnce(new ErreurApi(502, "bad_gateway", "Panne."));
    await act(() => expect(account.loginWithToken("tok-role")).rejects.toThrow("Panne."));
    expect(getToken()).toBe("tok-perso");
  });

  it("laisse la main au compte actif quand le nouveau n'est que pour une application", async () => {
    setToken("tok-perso");
    await renderAccounts();
    await act(async () => void (await account.loginWithToken("tok-role", false, { background: true })));
    expect(screen.getByText("actif:ada@example.org")).toBeInTheDocument();
    expect(getToken()).toBe("tok-perso");
    expect(account.otherAccounts.map((a) => a.memberId)).toEqual(["role"]);

    await act(() => account.establishSsoFor("role"));
    expect(ssoApi.establishSessionAs).toHaveBeenCalledWith("tok-role");
    expect(ssoApi.establishSession).not.toHaveBeenCalled();
  });

  it("ne compte pas deux fois un compte reconnecté", async () => {
    setToken("tok-perso");
    await renderAccounts();
    ACCOUNTS["tok-perso-2"] = ACCOUNTS["tok-perso"];
    await act(async () => void (await account.loginWithToken("tok-perso-2")));
    expect(account.otherAccounts).toEqual([]);
    expect(getToken()).toBe("tok-perso-2");
  });

  it("remonte la page et vide le cache au changement : rien du compte précédent ne reste", async () => {
    const queryClient = new QueryClient();
    setToken("tok-perso");
    await renderAccounts(queryClient);
    await act(async () => void (await account.loginWithToken("tok-role", false, { background: true })));
    queryClient.setQueryData(["members"], "vus par perso");
    const before = mounts;
    await act(() => account.switchAccount("role"));
    expect(mounts).toBe(before + 1);
    expect(queryClient.getQueryData(["members"])).toBeUndefined();
  });

  it("garde un compte dont la session a expiré, déconnecté, et l'actif reste en place", async () => {
    setToken("tok-perso");
    const role = { memberId: "role", name: "SI", email: "si@example.org", initials: "S", persist: false };
    setParkedAccounts([{ ...role, token: "mort" }]);
    await renderAccounts();
    const error = await act(() => account.switchAccount("role").catch((err: unknown) => err));
    expect(error).toBeInstanceOf(AccountSessionExpiredError);
    // De quoi le reconnecter sans rien redemander.
    expect((error as AccountSessionExpiredError).account?.email).toBe("si@example.org");
    expect(account.otherAccounts).toEqual([{ ...role, token: null }]);
    expect(screen.getByText("actif:ada@example.org")).toBeInTheDocument();

    // Le choisir de nouveau ne rappelle pas le serveur : on sait déjà.
    vi.mocked(meApi.getAs).mockClear();
    await act(() =>
      expect(account.switchAccount("role")).rejects.toBeInstanceOf(AccountSessionExpiredError),
    );
    expect(meApi.getAs).not.toHaveBeenCalled();

    // Reconnecté, il retrouve sa place ; puis, déconnecté, il peut être retiré.
    await act(async () => void (await account.loginWithToken("tok-role", false, { background: true })));
    expect(account.otherAccounts.map((a) => [a.memberId, a.token])).toEqual([["role", "tok-role"]]);
    act(() => account.forgetAccount("role"));
    expect(account.otherAccounts).toEqual([]);
  });

  it("dit déconnecté le compte expiré que l'on quitte pour un autre", async () => {
    setToken("tok-perso");
    setParkedAccounts([
      { memberId: "role", name: "SI", email: "si@example.org", initials: "S", token: "tok-role", persist: false },
    ]);
    await renderAccounts();
    act(() => signalerNonAuthentifie());
    await act(() => account.switchAccount("role"));
    expect(account.otherAccounts.map((a) => [a.memberId, a.token])).toEqual([["perso", null]]);
  });

  it("retrouve le compte actif déconnecté quand sa session est morte au rechargement", async () => {
    setToken("tok-perso", { persist: true });
    await renderAccounts();
    cleanup();
    setToken("mort", { persist: true });
    await renderAccounts();
    expect(screen.getByText("aucun")).toBeInTheDocument();
    expect(account.otherAccounts.map((a) => [a.email, a.token])).toEqual([["ada@example.org", null]]);
  });

  it("ne déconnecte que le compte actif, sans passer à l'autre d'office", async () => {
    setToken("tok-perso");
    await renderAccounts();
    await act(async () => void (await account.loginWithToken("tok-role")));
    await act(() => account.logout());
    expect(screen.getByText("aucun")).toBeInTheDocument();
    expect(getToken()).toBeNull();
    expect(account.otherAccounts.map((a) => [a.memberId, a.token])).toEqual([
      ["perso", "tok-perso"],
      ["role", null],
    ]);
  });

  it("déconnecte tous les comptes, même si un appel échoue, et les garde dans la liste", async () => {
    setToken("tok-perso");
    await renderAccounts();
    await act(async () => void (await account.loginWithToken("tok-role")));
    vi.mocked(meApi.logoutAllAs).mockRejectedValueOnce(new ErreurApi(401, "unauthenticated", "Expirée."));
    await act(() => account.logoutAll());
    expect(vi.mocked(meApi.logoutAllAs).mock.calls.map(([token]) => token)).toEqual([
      "tok-role",
      "tok-perso",
    ]);
    expect(screen.getByText("aucun")).toBeInTheDocument();
    expect(getToken()).toBeNull();
    expect(account.otherAccounts.map((a) => [a.memberId, a.token])).toEqual([
      ["perso", null],
      ["role", null],
    ]);
  });

  it("suit un changement de compte fait dans un autre onglet", async () => {
    setToken("tok-perso");
    await renderAccounts();
    const before = mounts;
    const peer = new BroadcastChannel(CHANNEL_NAME);
    const parked = {
      memberId: "perso",
      name: "Ada Lovelace",
      email: "ada@example.org",
      initials: "AL",
      token: "tok-perso",
      persist: false,
    };
    peer.postMessage({ type: "accounts", accounts: [parked] });
    peer.postMessage({ type: "token", token: "tok-role", persist: false });
    expect(await screen.findByText("actif:si@example.org")).toBeInTheDocument();
    await waitFor(() => expect(account.otherAccounts.map((a) => a.memberId)).toEqual(["perso"]));
    expect(mounts).toBe(before + 1);
    peer.close();
  });

  it("recouvre la page si un autre compte a pris la main sans qu'on puisse le lire", async () => {
    setToken("tok-perso");
    await renderAccounts();
    vi.mocked(meApi.get).mockRejectedValue(new Error("réseau"));
    const peer = new BroadcastChannel(CHANNEL_NAME);
    peer.postMessage({ type: "token", token: "tok-role", persist: false });
    await waitFor(() => expect(account.sessionExpired).toBe(true));
    peer.close();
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
