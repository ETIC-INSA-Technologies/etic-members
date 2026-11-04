import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PolesPage } from "./PolesPage";
import { polesApi } from "../../api/poles";
import { positionsApi } from "../../api/positions";
import { ErreurApi } from "@etic-insa/auth";
import type { Pole, Position } from "../../types/api";

let permissions = new Set<string>();
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: (code: string) => permissions.has(code),
    me: { member_id: "x" },
  }),
}));
vi.mock("../../api/poles", () => ({
  polesApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../api/positions", () => ({
  positionsApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../api/groups", () => ({
  groupsApi: {
    list: vi.fn().mockResolvedValue({
      items: [{ id: "g1", code: "bureau", name: "Bureau", is_system: true }],
    }),
  },
}));

const POLES: Pole[] = [
  { id: "p1", code: "marketing", name: "Marketing", description: null, is_system: false },
  { id: "p2", code: "dsi", name: "DSI", description: null, is_system: false },
];

const DATES = { created_at: "2026-09-01T10:00:00Z", updated_at: "2026-09-01T10:00:00Z" };
const POSTES: Position[] = [
  {
    id: "q1",
    code: "president",
    name: "Président",
    description: null,
    category: "president",
    pole: "dsi",
    is_board: true,
    is_critical: true,
    groups: ["bureau"],
    ...DATES,
  },
  {
    id: "q2",
    code: "charge_com",
    name: "Chargé de communication",
    description: null,
    category: "other",
    pole: "marketing",
    is_board: false,
    is_critical: false,
    groups: [],
    ...DATES,
  },
];

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter>
      <PolesPage />
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

const MANAGE = ["eticmembers.org.read", "eticmembers.org.manage"];

beforeEach(() => {
  permissions = new Set(MANAGE);
  localStorage.clear();
  vi.mocked(polesApi.list).mockReset().mockResolvedValue({ items: POLES } as never);
  vi.mocked(positionsApi.list).mockReset().mockResolvedValue({ items: POSTES } as never);
  vi.mocked(polesApi.remove).mockReset();
  vi.mocked(polesApi.update).mockReset();
  vi.mocked(positionsApi.remove).mockReset();
});

afterEach(() => cleanup());

/** Les deux tableaux une fois leurs lignes arrivées : ils sont là dès le chargement, avec des
 *  lignes fantômes. */
async function tables() {
  const poles = await screen.findByRole("table", { name: "Pôles" });
  const postes = await screen.findByRole("table", { name: "Postes" });
  await within(poles).findByText("Marketing");
  await within(postes).findByText("Chargé de communication");
  return { poles, postes };
}

describe("PolesPage", () => {
  it("liste les pôles (triés par nom, avec leur nombre de postes) et les postes", async () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Pôles et postes" })).toBeInTheDocument();
    const { poles, postes } = await tables();
    const lignes = within(poles).getAllByRole("row").slice(1);
    expect(lignes.map((l) => within(l).getAllByRole("cell")[0].textContent)).toEqual([
      "DSI",
      "Marketing",
    ]);
    expect(within(lignes[0]).getAllByRole("cell")[2]).toHaveTextContent("1");

    // Le pôle s'affiche par son nom, les groupes obligatoires aussi ; le CA et le cadenas
    // d'un poste critique sont nommés.
    const president = within(postes).getByRole("row", { name: /Président/ });
    expect(within(president).getByText("DSI")).toBeInTheDocument();
    expect(within(president).getByText("Bureau")).toBeInTheDocument();
    expect(
      within(president).getByRole("img", { name: /Poste critique/ }),
    ).toBeInTheDocument();
    expect(
      within(president).getByLabelText("Membre du conseil d'administration"),
    ).toBeInTheDocument();
  });

  it("filtre les postes par pôle", async () => {
    const user = userEvent.setup();
    renderPage();
    const { postes } = await tables();
    await user.click(screen.getByRole("combobox", { name: "Filtrer par pôle" }));
    await user.click(await screen.findByRole("option", { name: "Marketing" }));
    await waitFor(() =>
      expect(within(postes).queryByRole("row", { name: /Président/ })).not.toBeInTheDocument(),
    );
    expect(within(postes).getByRole("row", { name: /Chargé de communication/ })).toBeInTheDocument();
  });

  it("trie les postes par le libellé affiché du pôle", async () => {
    const user = userEvent.setup();
    renderPage();
    const { postes } = await tables();
    const noms = () =>
      within(postes)
        .getAllByRole("row")
        .slice(1)
        .map((l) => within(l).getAllByRole("cell")[0].textContent);
    expect(noms()).toEqual(["Chargé de communication", "Président"]);
    await user.click(within(postes).getByRole("button", { name: /Pôle/ }));
    // DSI (Président) avant Marketing (Chargé de communication).
    await waitFor(() => expect(noms()).toEqual(["Président", "Chargé de communication"]));
  });

  it("modifie un pôle depuis son nom", async () => {
    const user = userEvent.setup();
    vi.mocked(polesApi.update).mockResolvedValue({} as never);
    renderPage();
    const { poles } = await tables();
    await user.click(within(poles).getByRole("button", { name: "Marketing" }));
    const dialogue = await screen.findByRole("dialog", { name: "Modifier le pôle" });
    const champ = within(dialogue).getByRole("textbox", { name: /Nom du pôle/ });
    await waitFor(() => expect(champ).toHaveFocus());
    await user.clear(champ);
    await user.type(champ, "Communication");
    await user.click(within(dialogue).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() =>
      expect(polesApi.update).toHaveBeenCalledWith("marketing", { name: "Communication" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("verrouille la suppression d'un pôle qui a des postes, supprime les autres", async () => {
    const user = userEvent.setup();
    vi.mocked(polesApi.list).mockResolvedValue({
      items: [...POLES, { id: "p3", code: "rh", name: "RH", description: null, is_system: false }],
    } as never);
    vi.mocked(polesApi.remove).mockResolvedValue({} as never);
    renderPage();
    const { poles } = await tables();

    const dsi = within(poles).getByRole("row", { name: /DSI/ });
    expect(within(dsi).getByRole("button", { name: "Supprimer ce pôle" })).toHaveAccessibleDescription(
      /Pôle utilisé par des postes/,
    );

    const rh = within(poles).getByRole("row", { name: /RH/ });
    await user.click(within(rh).getByRole("button", { name: "Supprimer ce pôle" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le pôle" });
    expect(dialogue).toHaveTextContent("Supprimer le pôle « RH » ?");
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(polesApi.remove).toHaveBeenCalledWith("rh"));
  });

  it("garde le dialogue ouvert et affiche le refus du serveur", async () => {
    const user = userEvent.setup();
    vi.mocked(positionsApi.remove).mockRejectedValue(
      new ErreurApi(409, "conflict", "Poste encore utilisé par des mandats", null),
    );
    renderPage();
    const { postes } = await tables();
    const ligne = within(postes).getByRole("row", { name: /Chargé de communication/ });
    await user.click(within(ligne).getByRole("button", { name: "Supprimer ce poste" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le poste" });
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    expect(
      await within(dialogue).findByText("Poste encore utilisé par des mandats"),
    ).toBeInTheDocument();
    expect(positionsApi.remove).toHaveBeenCalledWith("charge_com");
  });

  it("en lecture seule : ni ajout, ni modification, ni suppression", async () => {
    permissions = new Set(["eticmembers.org.read"]);
    renderPage();
    const { poles, postes } = await tables();
    expect(screen.queryByRole("button", { name: /Ajouter/ })).not.toBeInTheDocument();
    expect(within(poles).queryByRole("button", { name: "DSI" })).not.toBeInTheDocument();
    expect(within(poles).queryByRole("button", { name: /Supprimer/ })).not.toBeInTheDocument();
    expect(within(postes).queryByRole("button", { name: /Supprimer/ })).not.toBeInTheDocument();
    expect(within(postes).queryByRole("button", { name: "Président" })).not.toBeInTheDocument();
  });

  it("refuse la page sans droit de lecture", () => {
    permissions = new Set();
    renderPage();
    expect(screen.getByText(/Vous n'avez pas la permission nécessaire/)).toBeInTheDocument();
    expect(polesApi.list).not.toHaveBeenCalled();
  });

  it("pendant le chargement : les vrais tableaux, une annonce par carte", () => {
    const enAttente = () => new Promise<never>(() => {});
    vi.mocked(polesApi.list).mockImplementation(enAttente);
    vi.mocked(positionsApi.list).mockImplementation(enAttente);
    renderPage();

    const carte = (titre: string) =>
      screen.getByRole("heading", { name: titre }).closest<HTMLElement>('[data-slot="card"]')!;
    const enTetes = (table: HTMLElement) =>
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent);

    const poles = carte("Pôles");
    expect(within(poles).getAllByText("Chargement…")).toHaveLength(1);
    expect(enTetes(within(poles).getByRole("table", { name: "Pôles" }))).toEqual([
      "Nom",
      "Code",
      "Postes",
      "Actions",
    ]);

    const postes = carte("Postes");
    expect(within(postes).getAllByText("Chargement…")).toHaveLength(1);
    expect(enTetes(within(postes).getByRole("table", { name: "Postes" }))).toContain("Catégorie");
    // La barre d'outils reste là : filtre et choix des colonnes.
    expect(within(postes).getByRole("combobox", { name: "Filtrer par pôle" })).toBeInTheDocument();
    expect(within(postes).getByRole("button", { name: /Colonnes/ })).toBeInTheDocument();
  });

  it("affiche l'erreur de chargement des pôles", async () => {
    vi.mocked(polesApi.list).mockRejectedValue(new ErreurApi(500, "server_error", "Panne du serveur", null));
    renderPage();
    expect(await screen.findByText("Panne du serveur")).toBeInTheDocument();
  });
});
