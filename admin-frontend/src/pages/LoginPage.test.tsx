import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, act } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { LoginPage } from "./LoginPage";
import { AccountSessionExpiredError } from "../auth/AuthContext";
import { startGoogleLogin } from "../auth/googleAuth";
import { continueAfterLogin } from "../auth/ssoResumeNavigation";
import { ssoApi } from "../api/sso";
import type { ParkedAccount } from "../auth/tokenStorage";
import type { MeResponse } from "../types/api";

const auth = {
  me: null as MeResponse | null,
  isAuthenticated: false,
  isLoading: false,
  sessionExpired: false,
  otherAccounts: [] as ParkedAccount[],
  loginWithToken: vi.fn(),
  switchAccount: vi.fn(),
  establishSsoFor: vi.fn(),
  forgetAccount: vi.fn(),
};
vi.mock("../auth/AuthContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/AuthContext")>()),
  useAuth: () => auth,
}));
vi.mock("../api/sso", () => ({ ssoApi: { accounts: vi.fn() } }));
vi.mock("../auth/googleAuth", () => ({ startGoogleLogin: vi.fn() }));
vi.mock("../auth/ssoResumeNavigation", () => ({ continueAfterLogin: vi.fn() }));
// `useNavigate` réel par défaut ; un test le remplace pour observer le bouton « Continuer ».
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: vi.fn(actual.useNavigate) };
});

const RESUME = "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs&_sso_attempt=1";
const LOGIN_WITH_RESUME = `/login?resume=${encodeURIComponent(RESUME)}`;

function renderAt(path = "/login") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LoginPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  auth.isAuthenticated = false;
  auth.isLoading = false;
  auth.sessionExpired = false;
  auth.me = null;
  auth.otherAccounts = [];
  auth.loginWithToken.mockReset();
  auth.switchAccount.mockReset().mockResolvedValue(undefined);
  auth.establishSsoFor.mockReset().mockResolvedValue(undefined);
  auth.forgetAccount.mockReset();
  vi.mocked(ssoApi.accounts).mockReset().mockResolvedValue([]);
  vi.mocked(startGoogleLogin).mockReset().mockResolvedValue(undefined);
  vi.mocked(continueAfterLogin).mockReset().mockResolvedValue(undefined);
  vi.mocked(useNavigate).mockReset(); // retour à l'implémentation réelle
});

afterEach(() => cleanup());

describe("LoginPage — reprise SSO", () => {
  it("repart vers la reprise SSO quand la session est déjà ouverte", async () => {
    auth.isAuthenticated = true;
    renderAt(LOGIN_WITH_RESUME);
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(vi.mocked(continueAfterLogin).mock.calls[0][0]).toBe(RESUME);
  });

  it("va à l'accueil quand la session est ouverte et qu'il n'y a rien à reprendre", async () => {
    auth.isAuthenticated = true;
    renderAt("/login");
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(vi.mocked(continueAfterLogin).mock.calls[0][0]).toBeNull();
  });

  it("ne repart nulle part sans session", () => {
    renderAt(LOGIN_WITH_RESUME);
    expect(continueAfterLogin).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Se connecter avec Google/ })).toBeInTheDocument();
  });

  it("transmet le resume (et « Rester connecté ») au départ vers Google", async () => {
    renderAt(LOGIN_WITH_RESUME);
    fireEvent.click(screen.getByRole("checkbox", { name: "Rester connecté" }));
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(true, RESUME, null));
  });

  it("ignore un resume qui ne pointe pas sur l'endpoint d'autorisation", async () => {
    renderAt("/login?resume=https%3A%2F%2Fevil.example.com%2F");
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(false, null, null));
  });

  it("ne repart qu'une fois malgré la double exécution des effets (StrictMode)", async () => {
    auth.isAuthenticated = true;
    render(
      <StrictMode>
        <MemoryRouter initialEntries={[LOGIN_WITH_RESUME]}>
          <LoginPage />
        </MemoryRouter>
      </StrictMode>,
    );
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(continueAfterLogin).toHaveBeenCalledTimes(1);
  });

  it("repart de nouveau quand la page est restaurée depuis le bfcache", async () => {
    auth.isAuthenticated = true;
    renderAt(LOGIN_WITH_RESUME);
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));

    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(pageshow);
    });
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(2));
    expect(vi.mocked(continueAfterLogin).mock.calls[1][0]).toBe(RESUME);
  });

  it("affiche l'échec réseau de la reprise au lieu de partir", async () => {
    auth.isAuthenticated = true;
    vi.mocked(continueAfterLogin).mockRejectedValue(new Error("Impossible de contacter l'API."));
    renderAt(LOGIN_WITH_RESUME);
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de contacter l'API.");
  });
});

describe("LoginPage — retour à la page d'origine (next)", () => {
  const LOGIN_WITH_NEXT = `/login?next=${encodeURIComponent("/members/12?tab=groups")}`;

  it("transmet la page d'origine au départ vers Google", async () => {
    renderAt(LOGIN_WITH_NEXT);
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    await waitFor(() =>
      expect(startGoogleLogin).toHaveBeenCalledWith(false, null, "/members/12?tab=groups"),
    );
  });

  it("y retourne quand la session est ouverte", async () => {
    auth.isAuthenticated = true;
    renderAt(LOGIN_WITH_NEXT);
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(vi.mocked(continueAfterLogin).mock.calls[0][2]).toEqual({ next: "/members/12?tab=groups" });
  });

  it("ignore un next hors de l'application", async () => {
    renderAt(`/login?next=${encodeURIComponent("//evil.example.com/x")}`);
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(false, null, null));
  });

  it("laisse la reprise SSO primer sur next", async () => {
    renderAt(`${LOGIN_WITH_RESUME}&next=%2Fmembers`);
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(false, RESUME, null));
  });

  /**
   * Ce que ce test protège : une session expirée garde `me` (la page d'origine reste intacte tant
   * qu'on ne l'a pas quittée). Sans cette garde, /login repartait aussitôt vers `next`, sans
   * proposer de se reconnecter — une boucle.
   */
  it("propose de se reconnecter quand la session a expiré, sans repartir", async () => {
    auth.isAuthenticated = true;
    auth.sessionExpired = true;
    renderAt(LOGIN_WITH_NEXT);
    await act(async () => {});
    expect(continueAfterLogin).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Se connecter avec Google/ })).toBeInTheDocument();
  });
});

const PERSON = {
  member_id: "perso",
  account_type: "person",
  email: "ada@example.org",
  profile: { first_name: "Ada", last_name: "Lovelace" },
} as unknown as MeResponse;
const ROLE: ParkedAccount = {
  memberId: "role",
  name: "Responsable SI",
  email: "si@example.org",
  initials: "S",
  token: "tok-role",
  persist: false,
};

describe("LoginPage — choix du compte pour une application", () => {
  const CHOOSE = `${LOGIN_WITH_RESUME}&choose_account=1`;

  it("propose les comptes du navigateur et part avec celui choisi", async () => {
    // Un onglet ouvert par l'application : aucune session ici, seul le cookie les connaît.
    vi.mocked(ssoApi.accounts).mockResolvedValue([
      { member_id: "perso", display_name: "Ada Lovelace", email: "ada@example.org" },
      { member_id: "role", display_name: "Responsable SI", email: "si@example.org" },
    ]);
    renderAt(CHOOSE);
    fireEvent.click(await screen.findByRole("button", { name: /Responsable SI/ }));
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(auth.establishSsoFor).toHaveBeenCalledWith("role");
    expect(vi.mocked(continueAfterLogin).mock.calls[0][0]).toBe(`${RESUME}&account=role`);
    expect(auth.switchAccount).not.toHaveBeenCalled();
  });

  it("ne repart pas d'office avec le compte actif, et ne liste pas deux fois un compte", async () => {
    auth.isAuthenticated = true;
    auth.me = PERSON;
    auth.otherAccounts = [ROLE];
    vi.mocked(ssoApi.accounts).mockResolvedValue([
      { member_id: "perso", display_name: "Ada Lovelace", email: "ada@example.org" },
    ]);
    renderAt(CHOOSE);
    const list = await screen.findByRole("list", { name: "Comptes" });
    expect(list.querySelectorAll("li")).toHaveLength(2);
    expect(continueAfterLogin).not.toHaveBeenCalled();
  });

  it("demande aussi quand l'API a perdu ses cookies mais que deux comptes sont connectés ici", async () => {
    auth.isAuthenticated = true;
    auth.me = PERSON;
    auth.otherAccounts = [ROLE];
    renderAt(LOGIN_WITH_RESUME);
    expect(await screen.findByRole("button", { name: /Ada Lovelace/ })).toBeInTheDocument();
    expect(continueAfterLogin).not.toHaveBeenCalled();
  });

  it("garde les comptes de cet onglet quand la liste ne se charge pas", async () => {
    auth.isAuthenticated = true;
    auth.me = PERSON;
    vi.mocked(ssoApi.accounts).mockRejectedValue(new Error("Impossible de contacter l'API."));
    renderAt(CHOOSE);
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de contacter l'API.");
    expect(screen.getByRole("button", { name: /Ada Lovelace/ })).toBeEnabled();
  });

  it("reconnecte le compte choisi si sa session a expiré, sans perdre l'application", async () => {
    auth.otherAccounts = [ROLE];
    auth.establishSsoFor.mockRejectedValue(new AccountSessionExpiredError(ROLE));
    renderAt(CHOOSE);
    fireEvent.click(await screen.findByRole("button", { name: /Responsable SI/ }));
    await waitFor(() =>
      expect(startGoogleLogin).toHaveBeenCalledWith(false, RESUME, null, { email: "si@example.org" }),
    );
    expect(continueAfterLogin).not.toHaveBeenCalled();
  });

  it("affiche toute autre erreur sans partir", async () => {
    auth.otherAccounts = [ROLE];
    auth.establishSsoFor.mockRejectedValue(new Error("Impossible de contacter l'API."));
    renderAt(CHOOSE);
    fireEvent.click(await screen.findByRole("button", { name: /Responsable SI/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de contacter l'API.");
    expect(startGoogleLogin).not.toHaveBeenCalled();
  });

  it("ne dit déconnecté qu'un compte que le cookie ne connaît pas non plus", async () => {
    auth.otherAccounts = [
      { ...ROLE, token: null },
      { ...ROLE, memberId: "bureau", name: "Bureau", email: "bureau@example.org", token: null },
    ];
    vi.mocked(ssoApi.accounts).mockResolvedValue([
      { member_id: "role", display_name: "Responsable SI", email: "si@example.org" },
    ]);
    renderAt(CHOOSE);
    expect(await screen.findByRole("button", { name: /Bureau.*Déconnecté$/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Responsable SI/ }));
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(startGoogleLogin).not.toHaveBeenCalled();
  });

  it("ne demande pas de choisir quand l'autre compte est déconnecté", async () => {
    auth.isAuthenticated = true;
    auth.me = PERSON;
    auth.otherAccounts = [{ ...ROLE, token: null }];
    renderAt(LOGIN_WITH_RESUME);
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
  });

  it("garde la reprise en passant par Google pour un autre compte", async () => {
    renderAt(CHOOSE);
    fireEvent.click(await screen.findByRole("button", { name: "Utiliser un autre compte" }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(false, RESUME, null));
  });
});

describe("LoginPage — plusieurs comptes dans ETIC Members", () => {
  it("ajoute un compte sans repartir avec celui déjà connecté", async () => {
    auth.isAuthenticated = true;
    auth.me = PERSON;
    renderAt("/login?add_account=1");
    expect(screen.getByRole("heading", { name: "Ajouter un compte" })).toBeInTheDocument();
    await act(async () => {});
    expect(continueAfterLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Se connecter avec Google" }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(false, null, null));
  });

  it("après une déconnexion, propose l'autre compte connecté sans le prendre d'office", async () => {
    auth.otherAccounts = [ROLE];
    renderAt("/login");
    await act(async () => {});
    expect(auth.switchAccount).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Responsable SI/ }));
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(auth.switchAccount).toHaveBeenCalledWith("role");
  });

  it("reconnecte un compte déconnecté d'un clic, ou le retire de la liste", async () => {
    auth.otherAccounts = [{ ...ROLE, token: null }];
    renderAt("/login");
    fireEvent.click(screen.getByRole("button", { name: "Retirer Responsable SI de la liste" }));
    expect(auth.forgetAccount).toHaveBeenCalledWith("role");
    expect(startGoogleLogin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Déconnecté$/ }));
    await waitFor(() =>
      expect(startGoogleLogin).toHaveBeenCalledWith(false, null, null, { email: "si@example.org" }),
    );
    expect(auth.switchAccount).not.toHaveBeenCalled();
  });

  it("à l'ajout d'un compte, ne propose que ceux à reconnecter", () => {
    auth.isAuthenticated = true;
    auth.me = PERSON;
    auth.otherAccounts = [
      ROLE,
      { ...ROLE, memberId: "bureau", name: "Bureau", email: "bureau@example.org", token: null },
    ];
    renderAt("/login?add_account=1");
    expect(screen.getByRole("button", { name: /Bureau.*Déconnecté$/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Responsable SI/ })).not.toBeInTheDocument();
  });
});

describe("LoginPage — états", () => {
  it("attend le handshake cross-onglets avant de proposer Google", () => {
    auth.isLoading = true;
    renderAt("/login");
    expect(screen.getByRole("status")).toHaveTextContent("Vérification de la session…");
    expect(screen.queryByRole("button", { name: /Se connecter avec Google/ })).not.toBeInTheDocument();
  });

  it("explique un cookie SSO non renvoyé par le navigateur", () => {
    renderAt("/login?error=sso_cookie_unavailable");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Impossible d'établir la session SSO : votre navigateur n'a pas renvoyé le cookie de session d'ETIC Members.",
    );
    // La page reste utilisable : on peut retenter une connexion.
    expect(screen.getByRole("button", { name: /Se connecter avec Google/ })).toBeInTheDocument();
  });

  it("montre l'erreur SSO à un utilisateur déjà connecté au lieu de partir", async () => {
    auth.isAuthenticated = true;
    const navigate = vi.fn();
    vi.mocked(useNavigate).mockReturnValue(navigate);
    renderAt("/login?error=sso_cookie_unavailable");

    expect(screen.getByRole("alert")).toHaveTextContent(/Impossible d'établir la session SSO/);
    await act(async () => {});
    expect(continueAfterLogin).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    // Pas de nouvelle connexion Google à proposer : la session existe.
    expect(screen.queryByRole("button", { name: /Se connecter avec Google/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Continuer vers ETIC Members" }));
    expect(navigate).toHaveBeenCalledWith("/", { replace: true });
    expect(continueAfterLogin).not.toHaveBeenCalled();
  });

  it("donne un message générique pour un code d'erreur inconnu", () => {
    renderAt("/login?error=something_else");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "La connexion n'a pas pu aboutir (something_else).",
    );
  });

  it("n'affiche aucune erreur sans paramètre", () => {
    renderAt("/login");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("rend les contrôles au retour arrière depuis Google (bfcache)", async () => {
    vi.mocked(startGoogleLogin).mockReturnValue(new Promise(() => {})); // la page part vers Google
    renderAt("/login");
    const googleButton = screen.getByRole("button", { name: /Se connecter avec Google/ });
    fireEvent.click(googleButton);
    expect(googleButton).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Rester connecté" })).toHaveAttribute("aria-disabled", "true");

    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(pageshow);
    });
    expect(googleButton).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: "Rester connecté" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("affiche l'erreur du départ vers Google et rend le bouton", async () => {
    vi.mocked(startGoogleLogin).mockRejectedValue(new Error("VITE_GOOGLE_CLIENT_ID n'est pas configuré."));
    renderAt("/login");
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/VITE_GOOGLE_CLIENT_ID/);
    expect(screen.getByRole("button", { name: /Se connecter avec Google/ })).toBeEnabled();
  });
});
