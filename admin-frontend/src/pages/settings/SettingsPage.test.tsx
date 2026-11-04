import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "./SettingsPage";
import { settingsApi } from "../../api/settings";
import type { AppSettings } from "../../types/api";

vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock("../../api/settings", () => ({
  settingsApi: { get: vi.fn(), update: vi.fn() },
}));

const MB = 1024 * 1024;
const VALUES = {
  db_backup_max_count: 8,
  media_backup_max_count: 4,
  db_backup_cron: "0 3 * * 0",
  media_backup_cron: "0 3 * * 0",
  mandate_changeover: "04-01",
  mandate_start_year: 2010,
  max_photo_size_bytes: 5 * MB,
  max_membership_form_size_bytes: 5 * MB,
  max_request_body_bytes: 8 * MB,
};
// Les réglages valent leurs défauts : l'état dans lequel la page s'ouvre presque toujours.
const SETTINGS: AppSettings = { ...VALUES, defaults: { ...VALUES } };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Routeur « data » : la page retient une navigation quand le formulaire est modifié
  // (`useBlocker`), qui n'existe pas avec un <MemoryRouter> ordinaire.
  const router = createMemoryRouter([{ path: "/", element: <SettingsPage /> }]);
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const resetLinks = () => screen.queryAllByRole("button", { name: /^Rétablir/ });

beforeEach(() => {
  vi.mocked(settingsApi.get).mockResolvedValue(SETTINGS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SettingsPage", () => {
  it("garde la forme de la page pendant le chargement, annoncé une seule fois", async () => {
    vi.mocked(settingsApi.get).mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(await screen.findAllByText("Chargement…")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Paramètres" })).toBeInTheDocument();
    // Les trois cartes, avec leurs vrais titres et libellés, sans aucun champ.
    const titres = document.querySelectorAll("[data-slot=card-title]");
    expect(Array.from(titres, (titre) => titre.textContent)).toEqual([
      "Sauvegardes",
      "Taille maximale des envois",
      "Mandat",
    ]);
    expect(screen.getByText("Plafond global d'une requête")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("ne dit pas la valeur par défaut d'un champ qui la porte déjà", async () => {
    renderPage();
    await screen.findByLabelText("Copies conservées", { selector: "#db-max" });
    expect(resetLinks()).toHaveLength(0);
    // Aucune ligne d'aide sous un champ : le « Défaut : … » qui subsiste est celui des deux
    // expressions CRON, replié dans son dépliant (absent du DOM, ou dans un <details> fermé).
    const visibleDefaults = screen
      .queryAllByText(/Défaut/)
      .filter((line) => !line.closest("details:not([open])"));
    expect(visibleDefaults).toHaveLength(0);
  });

  it("propose de rétablir le défaut dès que la valeur s'en écarte, et le rétablit", async () => {
    renderPage();
    const field = await screen.findByLabelText("Copies conservées", { selector: "#db-max" });

    fireEvent.change(field, { target: { value: "12" } });
    const reset = await screen.findByRole("button", { name: "Rétablir 8" });
    // Le champ modifié seul : les cinq autres réglages restent muets.
    expect(resetLinks()).toHaveLength(1);

    fireEvent.click(reset);
    await waitFor(() => expect(field).toHaveValue("8"));
    expect(resetLinks()).toHaveLength(0);
  });

  it("garde le retour au défaut sous une valeur refusée, avec l'erreur", async () => {
    renderPage();
    const body = await screen.findByLabelText("Plafond global d'une requête");

    // Sous le plafond par fichier (5 Mo) : la règle ne s'énonce qu'ici, quand on l'enfreint.
    fireEvent.change(body, { target: { value: "3" } });
    expect(
      await screen.findByText("Doit être supérieur ou égal au plus grand plafond par fichier."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Rétablir 8 Mo" }));
    await waitFor(() => expect(body).toHaveValue("8"));
    expect(
      screen.queryByText("Doit être supérieur ou égal au plus grand plafond par fichier."),
    ).not.toBeInTheDocument();
  });

  it("rétablit le jour et le mois de la date de changement de mandat", async () => {
    const user = userEvent.setup();
    renderPage();
    const month = await screen.findByRole("combobox", { name: "Mois" });

    await user.click(month);
    await user.click(await screen.findByRole("option", { name: "juin" }));
    await waitFor(() => expect(month).toHaveTextContent("juin"));
    await user.click(await screen.findByRole("button", { name: "Rétablir 1 avril" }));

    await waitFor(() => expect(month).toHaveTextContent("avril"));
    expect(screen.getByLabelText("Jour")).toHaveValue("1");
  });
});
