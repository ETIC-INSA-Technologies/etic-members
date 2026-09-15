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

function tree(path: string) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<LoginProbe />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/profile" element={<div>Mon profil</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function renderAt(path: string) {
  return render(tree(path));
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

  it("avec une reprise SSO, ne transmet qu'elle", () => {
    renderAt(`/profile?tab=security&resume=${encodeURIComponent(RESUME)}`);
    expect(screen.getByText(`login?resume=${encodeURIComponent(RESUME)}`)).toBeInTheDocument();
  });

  it("sans reprise SSO valide, transmet la page demandée pour y revenir après le login", () => {
    renderAt("/profile?tab=security");
    expect(screen.getByText(`login?next=${encodeURIComponent("/profile?tab=security")}`)).toBeInTheDocument();
  });

  it("après une déconnexion, renvoie à un login nu : le compte suivant n'a rien à faire ici", () => {
    auth.isAuthenticated = true;
    const view = renderAt("/profile");
    expect(screen.getByText("Mon profil")).toBeInTheDocument();
    auth.isAuthenticated = false;
    view.rerender(tree("/profile"));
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
