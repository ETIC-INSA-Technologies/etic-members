import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerPage } from "./ServerPage";

let canManageSystem = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => canManageSystem }),
}));
// Les onglets ont leurs propres tests : ici, seulement lequel est monté.
vi.mock("./MetricsTab", () => ({ MetricsTab: () => <p>Contenu métriques</p> }));
vi.mock("./ErrorsTab", () => ({ ErrorsTab: () => <p>Contenu erreurs</p> }));
vi.mock("./BackupsTab", () => ({ BackupsTab: () => <p>Contenu sauvegardes</p> }));
vi.mock("./StorageTab", () => ({ StorageTab: () => <p>Contenu stockage</p> }));

function Location() {
  const location = useLocation();
  return <output aria-label="Adresse">{location.search}</output>;
}

function renderPage(url = "/server") {
  render(
    <MemoryRouter initialEntries={[url]}>
      <ServerPage />
      <Location />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  canManageSystem = true;
});

afterEach(() => cleanup());

describe("ServerPage", () => {
  it("ouvre l'onglet Métriques par défaut, et lui seul", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Gestion serveur" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Métriques" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Contenu métriques")).toBeInTheDocument();
    expect(screen.queryByText("Contenu erreurs")).not.toBeInTheDocument();
  });

  it("ouvre l'onglet demandé par l'URL", () => {
    renderPage("/server?tab=backups");
    expect(screen.getByRole("tab", { name: "Sauvegardes" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("Contenu sauvegardes")).toBeInTheDocument();
  });

  it("ignore un onglet inconnu", () => {
    renderPage("/server?tab=inconnu");
    expect(screen.getByText("Contenu métriques")).toBeInTheDocument();
  });

  it("garde l'onglet choisi dans l'URL", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: "Stockage interne" }));
    expect(await screen.findByText("Contenu stockage")).toBeInTheDocument();
    expect(screen.getByLabelText("Adresse")).toHaveTextContent("?tab=storage");
    expect(screen.queryByText("Contenu métriques")).not.toBeInTheDocument();
  });

  it("refuse l'accès sans la permission de gestion du système", () => {
    canManageSystem = false;
    renderPage();
    expect(screen.getByText(/Vous n'avez pas la permission nécessaire/)).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });
});
