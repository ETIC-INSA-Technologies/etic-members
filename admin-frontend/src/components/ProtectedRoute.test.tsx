import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { ProtectedRoute } from "./ProtectedRoute";

const auth = { isAuthenticated: false, isLoading: false };
vi.mock("../auth/AuthContext", () => ({ useAuth: () => auth }));

const RESUME = "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs&state=x&_sso_attempt=1";

function LoginProbe() {
  const location = useLocation();
  return <div>login{location.search}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<LoginProbe />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/profile" element={<div>Mon profil</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  auth.isAuthenticated = false;
  auth.isLoading = false;
});

/**
 * Ce que ce test protège : la reprise SSO tenue sur `/profile?resume=…` par l'API. Une
 * redirection vers un `/login` nu perdait la query — et un login satellite finissait sur ETIC
 * Members, le satellite attendant toujours son code.
 */
describe("ProtectedRoute", () => {
  it("renvoie au login en conservant la reprise SSO", () => {
    renderAt(`/profile?resume=${encodeURIComponent(RESUME)}`);
    expect(screen.getByText(`login?resume=${encodeURIComponent(RESUME)}`)).toBeInTheDocument();
  });

  it("retire _profile_prompted de la reprise : seule l'API le pose, après avoir montré l'invite", () => {
    renderAt(`/profile?resume=${encodeURIComponent(`${RESUME}&_profile_prompted=1`)}`);
    expect(screen.getByText(`login?resume=${encodeURIComponent(RESUME)}`)).toBeInTheDocument();
  });

  it("ne transmet ni les autres paramètres, ni un resume invalide", () => {
    renderAt(`/profile?tab=security&resume=${encodeURIComponent(RESUME)}`);
    expect(screen.getByText(`login?resume=${encodeURIComponent(RESUME)}`)).toBeInTheDocument();
    cleanup();
    renderAt("/profile?tab=security&resume=https%3A%2F%2Fevil.example.com%2F");
    expect(screen.getByText("login")).toBeInTheDocument();
  });

  it("renvoie à un login sans query quand la page n'en avait pas", () => {
    renderAt("/profile");
    expect(screen.getByText("login")).toBeInTheDocument();
  });

  it("attend la fin du chargement avant de décider", () => {
    auth.isLoading = true;
    renderAt("/profile?resume=x");
    expect(screen.getByRole("status")).toHaveTextContent("Vérification de la session…");
    expect(screen.queryByText(/^login/)).not.toBeInTheDocument();
  });

  it("laisse passer une session ouverte", () => {
    auth.isAuthenticated = true;
    renderAt("/profile");
    expect(screen.getByText("Mon profil")).toBeInTheDocument();
  });
});
