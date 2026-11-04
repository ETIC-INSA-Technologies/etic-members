import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MandatePage } from "./MandatePage";
import { mandateApi } from "../../api/mandate";
import { ErreurApi } from "@etic-insa/auth";

let permissions = new Set<string>();
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: (code: string) => permissions.has(code),
    me: { member_id: "x" },
  }),
}));
vi.mock("../../api/mandate", () => ({
  mandateApi: {
    currentOfficers: vi.fn(),
    mandateYears: vi.fn(),
    listMandates: vi.fn(),
    createMandate: vi.fn(),
    updateMandate: vi.fn(),
    deleteMandate: vi.fn(),
  },
}));
vi.mock("../../api/poles", () => ({
  polesApi: {
    list: vi.fn().mockResolvedValue({ items: [{ id: "p1", code: "bureau", name: "Bureau" }] }),
  },
}));
vi.mock("../../api/positions", () => ({
  positionsApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        { id: "q1", code: "president", name: "Président", pole: "bureau", groups: ["bureau"] },
        { id: "q2", code: "tresorier", name: "Trésorier", pole: "bureau", groups: [] },
      ],
    }),
  },
}));
vi.mock("../../api/groups", () => ({
  groupsApi: {
    list: vi.fn().mockResolvedValue({
      items: [{ id: "g1", code: "bureau", name: "Bureau", is_system: false }],
    }),
  },
}));

const OFFICER = {
  id: "o1",
  member_id: "m1",
  first_name: "Ada",
  last_name: "Lovelace",
  email: "ada@etic-insa.com",
  position_id: "q1",
  position: "Président",
  category: "president",
  is_board: true,
  pole: "bureau",
};
const MANDATS = [
  { ...OFFICER, id: "d1", mandate_year: "2026-2027" },
  {
    ...OFFICER,
    id: "d2",
    member_id: "m2",
    first_name: "Grace",
    last_name: "Hopper",
    email: "grace@etic-insa.com",
    position_id: "q2",
    position: "Trésorier",
    is_board: false,
    mandate_year: "2026-2027",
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
    <MemoryRouter initialEntries={["/mandate"]}>
      <Routes>
        <Route path="/mandate" element={<MandatePage />} />
        <Route path="/mandate/handover" element={<p>Page de passation</p>} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

/** Le tableau des mandats une fois ses lignes arrivées : il est là dès le chargement, avec des
 *  lignes fantômes. */
async function mandatsCharges() {
  const table = await screen.findByRole("table", { name: "Mandats" });
  await within(table).findByRole("link", { name: "Ada Lovelace" });
  return table;
}

const READ = ["eticmembers.org.read"];

beforeEach(() => {
  permissions = new Set(READ);
  localStorage.clear();
  vi.mocked(mandateApi.currentOfficers).mockReset().mockResolvedValue({
    mandate_year: "2026-2027",
    president: OFFICER,
    treasurer: null,
    secretary_general: null,
  } as never);
  vi.mocked(mandateApi.mandateYears)
    .mockReset()
    .mockResolvedValue({ items: ["2026-2027", "2025-2026"], current: "2026-2027" } as never);
  vi.mocked(mandateApi.listMandates)
    .mockReset()
    .mockResolvedValue({ items: MANDATS } as never);
  vi.mocked(mandateApi.deleteMandate).mockReset();
});

afterEach(() => cleanup());

describe("MandatePage", () => {
  it("affiche le bureau actuel et les mandats de l'année la plus récente", async () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Mandat" })).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "Bureau actuel — 2026-2027" }),
    ).toBeInTheDocument();
    // Each filled post is one tile linking to the member's page; vacant ones are not links.
    expect(screen.getByRole("link", { name: "Président Ada Lovelace" })).toHaveAttribute(
      "href",
      "/members/m1",
    );
    expect(screen.getAllByText("Non défini")).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /^Trésorier/ })).not.toBeInTheDocument();

    const table = await mandatsCharges();
    await waitFor(() => expect(mandateApi.listMandates).toHaveBeenCalledWith("2026-2027"));
    const lignes = within(table).getAllByRole("row").slice(1);
    expect(lignes).toHaveLength(2);
    expect(within(lignes[0]).getByRole("link", { name: "Ada Lovelace" })).toHaveAttribute(
      "href",
      "/members/m1",
    );
    expect(within(lignes[0]).getByText("Bureau")).toBeInTheDocument();
    expect(within(lignes[0]).getByLabelText("Membre du conseil d'administration")).toBeInTheDocument();
  });

  it("filtre par groupe accordé par le poste", async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await mandatsCharges();
    await user.click(await screen.findByRole("combobox", { name: "Filtrer par groupe" }));
    await user.click(await screen.findByRole("option", { name: "Bureau" }));
    await waitFor(() =>
      expect(within(table).queryByRole("link", { name: "Grace Hopper" })).not.toBeInTheDocument(),
    );
    expect(within(table).getByRole("link", { name: "Ada Lovelace" })).toBeInTheDocument();
  });

  it("sans droit de gestion : ni ajout, ni passation, ni suppression", async () => {
    renderPage();
    const table = await mandatsCharges();
    expect(screen.queryByRole("button", { name: "Ajouter un mandat" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Utilitaire de passation" })).not.toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: "Supprimer ce mandat" })).toBeNull();
  });

  it("la passation exige aussi la gestion des membres", async () => {
    permissions = new Set([...READ, "eticmembers.org.manage"]);
    renderPage();
    await mandatsCharges();
    expect(screen.getByRole("button", { name: "Ajouter un mandat" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Utilitaire de passation" })).not.toBeInTheDocument();
  });

  it("ouvre l'introduction puis la passation", async () => {
    const user = userEvent.setup();
    permissions = new Set([...READ, "eticmembers.org.manage", "eticmembers.members.manage"]);
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Utilitaire de passation" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Utilitaire de passation" });
    expect(dialogue).toHaveTextContent("Année de mandat à préparer : 2027-2028");
    await user.click(within(dialogue).getByRole("button", { name: "Poursuivre" }));
    expect(await screen.findByText("Page de passation")).toBeInTheDocument();
  });

  it("supprime un mandat après confirmation", async () => {
    const user = userEvent.setup();
    permissions = new Set([...READ, "eticmembers.org.manage"]);
    vi.mocked(mandateApi.deleteMandate).mockResolvedValue(undefined as never);
    renderPage();
    const table = await mandatsCharges();
    const ligne = within(table).getByRole("row", { name: /Grace Hopper/ });
    await user.click(within(ligne).getByRole("button", { name: "Supprimer ce mandat" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le mandat" });
    expect(dialogue).toHaveTextContent(
      "Supprimer le mandat « Trésorier » de Grace Hopper pour 2026-2027 ?",
    );
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(mandateApi.deleteMandate).toHaveBeenCalledWith("d2"));
  });

  it("affiche le refus du serveur dans le dialogue de suppression", async () => {
    const user = userEvent.setup();
    permissions = new Set([...READ, "eticmembers.org.manage"]);
    vi.mocked(mandateApi.deleteMandate).mockRejectedValue(
      new ErreurApi(409, "conflict", "Mandat protégé", null),
    );
    renderPage();
    const table = await mandatsCharges();
    const ligne = within(table).getByRole("row", { name: /Grace Hopper/ });
    await user.click(within(ligne).getByRole("button", { name: "Supprimer ce mandat" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le mandat" });
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    expect(await within(dialogue).findByText(/Mandat protégé/)).toBeInTheDocument();
  });

  it("ouvre la modification au clic sur une ligne", async () => {
    const user = userEvent.setup();
    permissions = new Set([...READ, "eticmembers.org.manage"]);
    renderPage();
    const table = await mandatsCharges();
    await user.click(within(table).getByText("Trésorier"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("signale l'échec de chargement des mandats, avec « Réessayer »", async () => {
    vi.mocked(mandateApi.listMandates).mockRejectedValue(
      new ErreurApi(500, "boom", "Serveur indisponible", null),
    );
    renderPage();
    expect(await screen.findByText(/Serveur indisponible/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("pendant le chargement : la forme de la page, une annonce par carte", () => {
    const enAttente = () => new Promise<never>(() => {});
    vi.mocked(mandateApi.currentOfficers).mockImplementation(enAttente);
    vi.mocked(mandateApi.mandateYears).mockImplementation(enAttente);
    renderPage();

    const carte = (titre: RegExp) =>
      screen.getByRole("heading", { name: titre }).closest<HTMLElement>('[data-slot="card"]')!;
    const bureau = carte(/^Bureau actuel/);
    expect(within(bureau).getAllByText("Chargement…")).toHaveLength(1);

    const mandats = carte(/^Mandats$/);
    expect(within(mandats).getAllByText("Chargement…")).toHaveLength(1);
    // Le vrai tableau, en-têtes compris, et sa barre d'outils.
    const table = within(mandats).getByRole("table", { name: "Mandats" });
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Nom",
      "Poste",
      "Pôle",
    ]);
    expect(within(mandats).getByRole("combobox", { name: "Filtrer par groupe" })).toBeInTheDocument();
    // Les années ne sont pas encore connues : rien n'annonce qu'il n'y en a aucune.
    expect(within(mandats).queryByText("Aucune année")).not.toBeInTheDocument();
  });

  it("refuse l'accès sans la permission de lecture", () => {
    permissions = new Set();
    renderPage();
    expect(screen.getByText(/Vous n'avez pas la permission nécessaire/)).toBeInTheDocument();
  });
});
