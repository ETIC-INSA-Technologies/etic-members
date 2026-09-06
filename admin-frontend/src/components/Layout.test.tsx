import { act } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { Layout } from "./Layout";
import { setMobileViewport } from "../test/matchMedia";

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({
    me: {
      member_id: "00000000-0000-4000-8000-000000000001",
      account_type: "person",
      email: "ada@example.org",
      permissions: [],
      profile: { first_name: "Ada", last_name: "Lovelace" },
    },
    hasPermission: () => true,
    logout: vi.fn(),
  }),
}));

// Le Layout lit la fiche du membre affiché pour surligner le bon lien : hors sujet ici, et
// cela éviterait de monter un QueryClient.
vi.mock("../hooks/useMembers", () => ({
  useMember: () => ({ data: undefined }),
}));

vi.mock("../utils/profileCompletion", () => ({
  isProfilePromptDismissed: () => true,
  shouldPromptProfileCompletion: () => false,
}));

function renderLayout(initialPath = "/members") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/members" element={<div>Page membres</div>} />
          <Route path="/groups" element={<div>Page groupes</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const sidebar = () => document.getElementById("app-sidebar") as HTMLElement;
const toggle = () => screen.getByRole("button", { name: "Ouvrir le menu" });

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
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
