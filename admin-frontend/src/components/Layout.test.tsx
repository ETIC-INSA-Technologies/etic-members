import { StrictMode, act } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { Layout } from "./Layout";
import { resumeSso } from "../auth/ssoResumeNavigation";
import { setMobileViewport } from "../test/matchMedia";

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    me: {
      member_id: "00000000-0000-4000-8000-000000000001",
      account_type: "person",
      email: "ada@example.org",
      permissions: [],
      preferences: { theme: "system" },
      profile: { first_name: "Ada", last_name: "Lovelace" },
    },
    setTheme: vi.fn(),
    hasPermission: () => true,
    logout: vi.fn(),
  }),
}));

// Le Layout lit la fiche du membre affiché pour surligner le bon lien : hors sujet ici, et
// cela éviterait de monter un QueryClient.
vi.mock("../hooks/useMembers", () => ({
  useMember: () => ({ data: undefined }),
}));

// L'invite de complétion de profil : fermée par défaut, un test l'ouvre en basculant `needed`.
const profilePrompt = vi.hoisted(() => ({ needed: false }));
vi.mock("../utils/profileCompletion", () => ({
  isProfilePromptDismissed: () => false,
  shouldPromptProfileCompletion: () => profilePrompt.needed,
}));
// Réduite à ses deux issues : le Layout ne s'intéresse qu'au moment où elle se referme.
vi.mock("./ProfileCompletionDialog", () => ({
  ProfileCompletionDialog: ({ onContinue }: { onContinue: () => void }) => (
    <div role="dialog" aria-label="Compléter mon profil">
      <button type="button" onClick={onContinue}>
        Enregistrer
      </button>
      <button type="button" onClick={onContinue}>
        Ignorer
      </button>
    </div>
  ),
}));

vi.mock("../auth/ssoResumeNavigation", () => ({ resumeSso: vi.fn() }));

function renderLayout(initialPath = "/members", { strict = false } = {}) {
  const tree = (
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/members" element={<div>Page membres</div>} />
          <Route path="/groups" element={<div>Page groupes</div>} />
          <Route path="/profile" element={<div>Page profil</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

const sidebar = () => document.getElementById("app-sidebar") as HTMLElement;
const toggle = () => screen.getByRole("button", { name: "Ouvrir le menu" });

beforeEach(() => {
  profilePrompt.needed = false;
  vi.mocked(resumeSso).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

const RESUME = "http://localhost:8000/api/v1/auth/sso/authorize?app=eticdocs";
const PROFILE_WITH_RESUME = `/profile?resume=${encodeURIComponent(RESUME)}`;

/**
 * Ce que ces tests protègent : le retour vers le satellite quand l'API a tenu le SSO sur
 * `/profile?resume=…` le temps que le profil soit complété. Repartir trop tôt court-circuite
 * l'invite ; ne pas repartir laisse le satellite sans code.
 */
describe("Layout — reprise SSO après l'invite de profil", () => {
  it("attend que l'invite soit répondue avant de repartir vers l'API", async () => {
    profilePrompt.needed = true;
    renderLayout(PROFILE_WITH_RESUME);

    expect(screen.getByRole("dialog", { name: "Compléter mon profil" })).toBeInTheDocument();
    expect(resumeSso).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Ignorer" }));
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(RESUME));
  });

  it("repart aussi après « Enregistrer »", async () => {
    profilePrompt.needed = true;
    renderLayout(PROFILE_WITH_RESUME);
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(RESUME));
  });

  it("repart tout de suite quand il n'y a rien à compléter", async () => {
    renderLayout(PROFILE_WITH_RESUME);
    await waitFor(() => expect(resumeSso).toHaveBeenCalledWith(RESUME));
  });

  it("ne repart qu'une fois malgré la double exécution des effets (StrictMode)", async () => {
    renderLayout(PROFILE_WITH_RESUME, { strict: true });
    await waitFor(() => expect(resumeSso).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(resumeSso).toHaveBeenCalledTimes(1);
  });

  it("repart de nouveau quand la page est restaurée depuis le bfcache", async () => {
    renderLayout(PROFILE_WITH_RESUME);
    await waitFor(() => expect(resumeSso).toHaveBeenCalledTimes(1));

    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(pageshow);
    });
    await waitFor(() => expect(resumeSso).toHaveBeenCalledTimes(2));
    expect(resumeSso).toHaveBeenLastCalledWith(RESUME);
  });

  it("ne repart pas sans resume", () => {
    renderLayout("/profile");
    expect(resumeSso).not.toHaveBeenCalled();
  });

  it("ne repart pas sur un resume qui n'est pas l'endpoint d'autorisation", () => {
    renderLayout("/profile?resume=https%3A%2F%2Fevil.example.com%2F");
    expect(resumeSso).not.toHaveBeenCalled();
  });

  it("affiche l'échec réseau de la reprise, la page restant en place", async () => {
    vi.mocked(resumeSso).mockRejectedValue(new Error("Impossible de contacter l'API."));
    renderLayout(PROFILE_WITH_RESUME);
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de contacter l'API.");
    expect(screen.getByText("Page profil")).toBeInTheDocument();
  });
});

describe("Layout — affichage ordinateur", () => {
  it("garde la colonne latérale telle quelle, sans tiroir ni barre supérieure", () => {
    renderLayout();

    expect(screen.queryByRole("button", { name: "Ouvrir le menu" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fermer le menu" })).not.toBeInTheDocument();
    expect(sidebar()).not.toHaveClass("sidebar-drawer");
    expect(sidebar()).not.toHaveAttribute("inert");
    expect(sidebar().parentElement).not.toHaveClass("is-mobile");
    // Les liens du menu sont atteignables directement, comme avant.
    expect(screen.getByRole("link", { name: "Groupes" })).toBeVisible();
  });
});

describe("Layout — tiroir de navigation sur mobile", () => {
  it("ferme le tiroir au repos et le rend inerte", () => {
    setMobileViewport(true);
    renderLayout();

    expect(sidebar()).toHaveClass("sidebar-drawer");
    expect(sidebar()).not.toHaveClass("open");
    expect(sidebar()).toHaveAttribute("inert");
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveAttribute("aria-controls", "app-sidebar");
    expect(screen.getByText("Page membres")).toBeInTheDocument();
  });

  it("ouvre le tiroir, y porte le focus, bloque le défilement et rend la page inerte", () => {
    setMobileViewport(true);
    renderLayout();

    fireEvent.click(toggle());

    expect(sidebar()).toHaveClass("open");
    expect(sidebar()).not.toHaveAttribute("inert");
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Fermer le menu" })).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");
    expect(screen.getByText("Page membres").closest(".main-area")).toHaveAttribute("inert");
  });

  it("se referme de lui-même à la navigation et rend le focus au bouton d'ouverture", () => {
    setMobileViewport(true);
    renderLayout();

    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole("link", { name: "Groupes" }));

    expect(screen.getByText("Page groupes")).toBeInTheDocument();
    expect(sidebar()).not.toHaveClass("open");
    expect(sidebar()).toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("");
    expect(toggle()).toHaveFocus();
  });

  it("se referme avec Échap, le bouton « Fermer » ou un clic sur le voile", () => {
    setMobileViewport(true);
    const { container } = renderLayout();

    fireEvent.click(toggle());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(sidebar()).not.toHaveClass("open");

    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole("button", { name: "Fermer le menu" }));
    expect(sidebar()).not.toHaveClass("open");

    fireEvent.click(toggle());
    fireEvent.click(container.querySelector(".nav-backdrop") as HTMLElement);
    expect(sidebar()).not.toHaveClass("open");
  });

  it("redevient une colonne ordinaire quand la fenêtre repasse sur ordinateur", () => {
    setMobileViewport(true);
    renderLayout();
    fireEvent.click(toggle());

    act(() => setMobileViewport(false));

    expect(screen.queryByRole("button", { name: "Ouvrir le menu" })).not.toBeInTheDocument();
    expect(sidebar()).not.toHaveClass("sidebar-drawer");
    expect(sidebar()).not.toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("");
  });
});
