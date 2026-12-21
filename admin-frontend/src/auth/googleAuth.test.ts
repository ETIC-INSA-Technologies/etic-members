import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import {
  clearLoginReturn,
  completeGoogleLogin,
  peekLoginNext,
  peekLoginResume,
  startGoogleLogin,
} from "./googleAuth";

vi.mock("../api/client", () => ({ api: { post: vi.fn() } }));
vi.mock("../config", () => ({ GOOGLE_CLIENT_ID: "client-id" }));
// Le PKCE est hors sujet ici : on fixe ses valeurs.
vi.mock("./pkce", () => ({
  generateCodeVerifier: () => "verifier",
  generateCodeChallenge: async () => "challenge",
  generateState: () => "state-1",
}));

const RESUME = "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs";
const RESUME_KEY = "etic_admin_login_resume";

const assign = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  sessionStorage.clear();
  assign.mockReset();
  vi.mocked(api.post).mockReset().mockResolvedValue({
    access_token: "tok",
    token_type: "Bearer",
    expires_in: 7200,
  });
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, origin: "http://localhost:5173", assign },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

/**
 * Ce que ce test protège : l'aller-retour du `resume` SSO à travers la redirection Google, qui
 * ne rend pas notre query string. Perdu, un login satellite finit sur ETIC Members.
 */
describe("googleAuth — resume SSO", () => {
  it("fait choisir un compte, sauf pour en reconnecter un : Google va droit à celui-là", async () => {
    const paramsOf = (call: number) => new URL(assign.mock.calls[call][0]).searchParams;
    await startGoogleLogin();
    expect(paramsOf(0).get("prompt")).toBe("select_account");
    expect(paramsOf(0).has("login_hint")).toBe(false);
    await startGoogleLogin(false, null, null, { email: "si@example.org" });
    expect(paramsOf(1).get("login_hint")).toBe("si@example.org");
    expect(paramsOf(1).has("prompt")).toBe(false);
  });

  it("pose le resume au départ, le rend à l'arrivée, et le garde jusqu'à ce qu'on l'efface", async () => {
    await startGoogleLogin(true, RESUME);
    expect(sessionStorage.getItem(RESUME_KEY)).toBe(RESUME);
    expect(assign).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/accounts\.google\.com\//));

    const completed = await completeGoogleLogin("code", "state-1");
    expect(completed).toEqual({ token: "tok", rememberMe: true, resume: RESUME, next: null });
    // Le matériel PKCE est consommé, le resume non : un échec après l'échange doit encore
    // pouvoir renvoyer au login *avec* lui.
    expect(sessionStorage.getItem("etic_admin_pkce_state")).toBeNull();
    expect(peekLoginResume()).toBe(RESUME);

    clearLoginReturn();
    expect(peekLoginResume()).toBeNull();
  });

  it("efface un resume précédent quand le login démarre sans", async () => {
    sessionStorage.setItem(RESUME_KEY, RESUME);
    await startGoogleLogin(false, null);
    expect(peekLoginResume()).toBeNull();
    expect(await completeGoogleLogin("code", "state-1")).toEqual({
      token: "tok",
      rememberMe: false,
      resume: null,
      next: null,
    });
  });

  it("fait traverser la redirection à la page d'origine, effacée avec le resume", async () => {
    await startGoogleLogin(false, null, "/members/12");
    expect((await completeGoogleLogin("code", "state-1")).next).toBe("/members/12");
    expect(peekLoginNext()).toBe("/members/12");
    clearLoginReturn();
    expect(peekLoginNext()).toBeNull();

    sessionStorage.setItem("etic_admin_login_next", "/members/12");
    await startGoogleLogin(false, null);
    expect(peekLoginNext()).toBeNull();
  });

  it("échange le code avec les cookies, pour recevoir celui du SSO", async () => {
    await startGoogleLogin(false, null);
    await completeGoogleLogin("code", "state-1");
    expect(api.post).toHaveBeenCalledWith(
      "/auth/google/token",
      {
        code: "code",
        code_verifier: "verifier",
        redirect_uri: "http://localhost:5173/auth/callback",
        remember_me: false,
      },
      { credentials: "include" },
    );
  });

  it("refuse un state qui ne correspond pas, sans appeler l'API", async () => {
    await startGoogleLogin(false, RESUME);
    await expect(completeGoogleLogin("code", "autre")).rejects.toThrow(/État OAuth invalide/);
    expect(api.post).not.toHaveBeenCalled();
    // Le resume survit à l'échec : la page de retour le réinjecte dans /login.
    expect(peekLoginResume()).toBe(RESUME);
  });
});
