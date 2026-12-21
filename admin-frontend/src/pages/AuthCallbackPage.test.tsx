import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { AuthCallbackPage } from "./AuthCallbackPage";
import { clearLoginReturn, completeGoogleLogin, peekLoginNext, peekLoginResume } from "../auth/googleAuth";
import { continueAfterLogin } from "../auth/ssoResumeNavigation";

vi.mock("../auth/googleAuth", () => ({
  completeGoogleLogin: vi.fn(),
  peekLoginResume: vi.fn(),
  peekLoginNext: vi.fn(),
  clearLoginReturn: vi.fn(),
}));
vi.mock("../auth/ssoResumeNavigation", () => ({ continueAfterLogin: vi.fn() }));
const loginWithToken = vi.fn();
const session = { isAuthenticated: false };
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ loginWithToken, ...session }) }));

// Tel que l'API le forge derrière un reverse proxy : l'origine sera remplacée par la nôtre.
const RAW_RESUME = "http://auth.etic-insa.com/api/v1/auth/sso/authorize?app=eticdocs";
const RESUME = "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs";
const CALLBACK = "/auth/callback?code=abc&state=xyz";

function LoginProbe() {
  const location = useLocation();
  return <div data-testid="login">{location.search}</div>;
}

function renderAt(path = CALLBACK) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/login" element={<LoginProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  document.title = "ETIC Members | Administration";
  session.isAuthenticated = false;
  loginWithToken.mockReset().mockResolvedValue({ member_id: "nouveau" });
  vi.mocked(completeGoogleLogin).mockReset();
  vi.mocked(peekLoginResume).mockReset().mockReturnValue(null);
  vi.mocked(peekLoginNext).mockReset().mockReturnValue(null);
  vi.mocked(clearLoginReturn).mockReset();
  vi.mocked(continueAfterLogin).mockReset().mockResolvedValue(undefined);
});

afterEach(() => cleanup());

describe("AuthCallbackPage", () => {
  it("ouvre la session puis reprend le SSO sans rétablir le cookie (déjà posé par l'échange)", async () => {
    vi.mocked(completeGoogleLogin).mockResolvedValue({
      token: "tok",
      rememberMe: true,
      resume: RAW_RESUME,
      next: null,
    });
    renderAt();

    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(completeGoogleLogin).toHaveBeenCalledWith("abc", "xyz");
    // Le compte n'est que pour l'application : un compte déjà actif dans ETIC Members le reste.
    expect(loginWithToken).toHaveBeenCalledWith("tok", true, { background: true });
    expect(clearLoginReturn).toHaveBeenCalledTimes(1);
    const [resume, , options] = vi.mocked(continueAfterLogin).mock.calls[0];
    expect(resume).toBe(`${RESUME}&account=nouveau`);
    expect(options).toEqual({ establish: false, next: null });
  });

  it("va à l'accueil sans reprise", async () => {
    vi.mocked(completeGoogleLogin).mockResolvedValue({ token: "tok", rememberMe: false, resume: null, next: null });
    renderAt();
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(vi.mocked(continueAfterLogin).mock.calls[0][0]).toBeNull();
  });

  it("affiche un state invalide et n'ouvre pas de session", async () => {
    vi.mocked(completeGoogleLogin).mockRejectedValue(
      new Error("État OAuth invalide (protection CSRF). Réessayez la connexion."),
    );
    renderAt();
    expect(await screen.findByRole("alert")).toHaveTextContent(/État OAuth invalide/);
    expect(loginWithToken).not.toHaveBeenCalled();
    expect(continueAfterLogin).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("affiche le refus de Google (?error=) sans tenter l'échange", async () => {
    renderAt("/auth/callback?error=access_denied");
    expect(await screen.findByRole("alert")).toHaveTextContent("Connexion Google refusée ou annulée (access_denied).");
    expect(completeGoogleLogin).not.toHaveBeenCalled();
  });

  it("signale une réponse incomplète", async () => {
    renderAt("/auth/callback?code=abc");
    expect(await screen.findByRole("alert")).toHaveTextContent(/code ou state manquant/);
    expect(completeGoogleLogin).not.toHaveBeenCalled();
  });

  it("renvoie au login avec le resume quand la session ne s'ouvre pas", async () => {
    vi.mocked(completeGoogleLogin).mockResolvedValue({ token: "tok", rememberMe: false, resume: RAW_RESUME, next: null });
    loginWithToken.mockRejectedValue(new Error("Compte désactivé."));
    vi.mocked(peekLoginResume).mockReturnValue(RAW_RESUME);
    renderAt();

    expect(await screen.findByRole("alert")).toHaveTextContent("Compte désactivé.");
    expect(clearLoginReturn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retour à la connexion" }));
    expect(screen.getByTestId("login")).toHaveTextContent(`?resume=${encodeURIComponent(RESUME)}`);
  });

  it("renvoie au choix du compte, pas à l'autre compte d'office, quand un ajout échoue", async () => {
    session.isAuthenticated = true;
    vi.mocked(completeGoogleLogin).mockRejectedValue(new Error("boom"));
    vi.mocked(peekLoginResume).mockReturnValue(RAW_RESUME);
    renderAt();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retour à la connexion" }));
    expect(screen.getByTestId("login")).toHaveTextContent("choose_account=1");
  });

  it("renvoie à un login nu quand il n'y avait pas de reprise", async () => {
    vi.mocked(completeGoogleLogin).mockRejectedValue(new Error("boom"));
    renderAt();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retour à la connexion" }));
    expect(screen.getByTestId("login").textContent).toBe("");
  });

  it("retourne à la page d'origine, revalidée", async () => {
    vi.mocked(completeGoogleLogin).mockResolvedValue({
      token: "tok",
      rememberMe: false,
      resume: null,
      next: "/members/12",
    });
    renderAt();
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(vi.mocked(continueAfterLogin).mock.calls[0][2]).toEqual({ establish: false, next: "/members/12" });

    cleanup();
    vi.mocked(continueAfterLogin).mockClear();
    vi.mocked(completeGoogleLogin).mockResolvedValue({
      token: "tok",
      rememberMe: false,
      resume: null,
      next: "https://evil.example.com/",
    });
    renderAt();
    await waitFor(() => expect(continueAfterLogin).toHaveBeenCalledTimes(1));
    expect(vi.mocked(continueAfterLogin).mock.calls[0][2]).toEqual({ establish: false, next: null });
  });

  it("renvoie au login avec la page d'origine quand la session ne s'ouvre pas", async () => {
    vi.mocked(completeGoogleLogin).mockRejectedValue(new Error("boom"));
    vi.mocked(peekLoginNext).mockReturnValue("/members/12");
    renderAt();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retour à la connexion" }));
    expect(screen.getByTestId("login")).toHaveTextContent(`?next=${encodeURIComponent("/members/12")}`);
  });

  it("annonce l'attente dans le titre de l'onglet, puis le rend", async () => {
    vi.mocked(completeGoogleLogin).mockReturnValue(new Promise(() => {}));
    const view = renderAt();
    expect(screen.getByRole("status")).toHaveTextContent("Validation du jeton Google…");
    expect(document.title).toBe("Connexion en cours… | ETIC Members");
    view.unmount();
    expect(document.title).toBe("ETIC Members | Administration");
  });
});
