import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AuthorizePage } from "./AuthorizePage";
import { ssoApi } from "../api/sso";

vi.mock("../api/sso", () => ({ ssoApi: { establishSession: vi.fn() } }));

const auth = { isAuthenticated: false, isLoading: false };
vi.mock("../auth/AuthContext", () => ({ useAuth: () => auth }));

const LINK =
  "/authorize?app=eticdocs" +
  "&redirect_uri=https%3A%2F%2Fdocs.etic-insa.com%2Fapi%2Fv1%2Fauth%2Fcallback" +
  "&state=nNgh6s0Yj64qy0TNXUT8AWrvPMdi6lPzwZEUKaTROf8";

const EXPECTED =
  "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs" +
  "&redirect_uri=https%3A%2F%2Fdocs.etic-insa.com%2Fapi%2Fv1%2Fauth%2Fcallback" +
  "&state=nNgh6s0Yj64qy0TNXUT8AWrvPMdi6lPzwZEUKaTROf8";

const replace = vi.fn();
const originalLocation = window.location;

beforeEach(() => {
  vi.mocked(ssoApi.establishSession).mockReset();
  replace.mockReset();
  auth.isAuthenticated = false;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...originalLocation, search: LINK.slice(LINK.indexOf("?")), replace },
  });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

function renderPage() {
  return render(
    <MemoryRouter>
      <AuthorizePage />
    </MemoryRouter>,
  );
}

/**
 * Transition page: it no longer mints anything, it forwards to the API's own authorization
 * endpoint with the same parameters — the server decides between code, login and error.
 */
describe("AuthorizePage — redirection vers l'endpoint serveur", () => {
  it("transmet les paramètres tels quels, sans session", async () => {
    renderPage();
    await waitFor(() => expect(replace).toHaveBeenCalledWith(EXPECTED));
    expect(ssoApi.establishSession).not.toHaveBeenCalled();
  });

  it("établit d'abord le cookie quand une session est ouverte ici", async () => {
    auth.isAuthenticated = true;
    vi.mocked(ssoApi.establishSession).mockResolvedValue(undefined);
    renderPage();
    await waitFor(() => expect(replace).toHaveBeenCalledWith(EXPECTED));
    expect(ssoApi.establishSession).toHaveBeenCalledTimes(1);
  });

  it("redirige quand même si le cookie ne peut pas être posé", async () => {
    auth.isAuthenticated = true;
    vi.mocked(ssoApi.establishSession).mockRejectedValue(new Error("boom"));
    renderPage();
    await waitFor(() => expect(replace).toHaveBeenCalledWith(EXPECTED));
  });

  it("refuse un lien sans paramètres", () => {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, search: "", replace },
    });
    renderPage();
    expect(screen.getByText(/Lien de connexion invalide/)).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });
});
