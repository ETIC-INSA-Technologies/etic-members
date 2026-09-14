import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, act } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { LoginPage } from "./LoginPage";
import { startGoogleLogin } from "../auth/googleAuth";
import { continueAfterLogin } from "../auth/ssoResumeNavigation";

const auth = { isAuthenticated: false, isLoading: false };
vi.mock("../auth/AuthContext", () => ({ useAuth: () => auth }));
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
    fireEvent.click(screen.getByLabelText("Rester connecté"));
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(true, RESUME));
  });

  it("ignore un resume qui ne pointe pas sur l'endpoint d'autorisation", async () => {
    renderAt("/login?resume=https%3A%2F%2Fevil.example.com%2F");
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    await waitFor(() => expect(startGoogleLogin).toHaveBeenCalledWith(false, null));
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

  it("affiche l'erreur du départ vers Google et rend le bouton", async () => {
    vi.mocked(startGoogleLogin).mockRejectedValue(new Error("VITE_GOOGLE_CLIENT_ID n'est pas configuré."));
    renderAt("/login");
    fireEvent.click(screen.getByRole("button", { name: /Se connecter avec Google/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/VITE_GOOGLE_CLIENT_ID/);
    expect(screen.getByRole("button", { name: /Se connecter avec Google/ })).toBeEnabled();
  });
});
