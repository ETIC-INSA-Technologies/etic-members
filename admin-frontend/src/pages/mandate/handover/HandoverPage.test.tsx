import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HandoverPage } from "./HandoverPage";
import { mandateApi } from "../../../api/mandate";
import { ErreurApi } from "@etic-insa/auth";
import type { HandoverContextResponse, HandoverPreviewResponse } from "../../../types/api";

let allowed = true;
vi.mock("../../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => allowed, me: { member_id: "me" } }),
}));
vi.mock("../../../api/mandate", () => ({
  mandateApi: {
    handoverContext: vi.fn(),
    handoverDraft: vi.fn(),
    saveHandoverDraft: vi.fn(),
    deleteHandoverDraft: vi.fn(),
    previewHandover: vi.fn(),
    commitHandover: vi.fn(),
  },
}));
vi.mock("../../../api/poles", () => ({
  polesApi: { list: vi.fn().mockResolvedValue({ items: [{ code: "dsi", name: "DSI" }] }) },
}));
vi.mock("../../../api/positions", () => ({
  positionsApi: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));

const CONTEXT: HandoverContextResponse = {
  current_year: "2026-2027",
  next_year: "2027-2028",
  apply_on: "2027-09-01",
  rows: [
    {
      mandate_id: "md1",
      member_id: "m1",
      first_name: "Ada",
      last_name: "Lovelace",
      email: "ada@example.com",
      member_status: "active",
      position_id: "p1",
      position: "Présidente",
      category: "board",
      is_board: true,
      pole: "dsi",
    },
    {
      mandate_id: "md2",
      member_id: "m2",
      first_name: "Bob",
      last_name: "Martin",
      email: "bob@example.com",
      member_status: "active",
      position_id: "p2",
      position: "Chargé de mission",
      category: "member",
      is_board: false,
      pole: "dsi",
    },
  ],
  existing_next: [],
  board_member_ids: ["m1"],
  pending_status_changes: [],
} as unknown as HandoverContextResponse;

const PLAN: HandoverPreviewResponse = {
  target_year: "2027-2028",
  apply_on: "2027-09-01",
  items: [
    {
      member_id: "m1",
      member_label: "Ada Lovelace",
      email: "ada@example.com",
      kind: "keep",
      action: "create",
      position_id: "p1",
      position: "Présidente",
      pole: "dsi",
      current_position: "Présidente",
      status_from: "active",
      status_to: "active",
      status_scheduled: false,
      errors: [],
    },
    {
      member_id: "m2",
      member_label: "Bob Martin",
      email: "bob@example.com",
      kind: "leave",
      action: "none",
      position_id: null,
      position: null,
      pole: null,
      current_position: "Chargé de mission",
      status_from: "active",
      status_to: "disabled",
      status_scheduled: true,
      errors: [],
    },
  ],
  counts: {
    total: 2,
    kept: 1,
    changed: 0,
    departures: 1,
    additions: 0,
    to_disable: 1,
    to_alumni: 0,
    invalid: 0,
  },
  errors: [],
  can_commit: true,
} as unknown as HandoverPreviewResponse;

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  // `useBlocker` (sortie qui attend l'écriture du brouillon) exige un routeur de données.
  const router = createMemoryRouter(
    [
      { path: "/mandate/handover", element: <HandoverPage /> },
      { path: "/mandate", element: <p>Page des mandats</p> },
    ],
    { initialEntries: ["/mandate/handover"] },
  );
  render(<RouterProvider router={router} />, { wrapper: Wrapper });
}

function decisionGroup(name: string) {
  return screen.getByRole("group", { name: `Décision pour ${name}` });
}

beforeEach(() => {
  allowed = true;
  vi.mocked(mandateApi.handoverContext).mockReset().mockResolvedValue(CONTEXT);
  vi.mocked(mandateApi.handoverDraft).mockReset().mockResolvedValue({ draft: null } as never);
  vi.mocked(mandateApi.saveHandoverDraft)
    .mockReset()
    .mockImplementation(async (_year, _payload, version) => ({ draft: { version: version + 1 } }) as never);
  vi.mocked(mandateApi.deleteHandoverDraft).mockReset().mockResolvedValue(undefined);
  vi.mocked(mandateApi.previewHandover).mockReset().mockResolvedValue(PLAN);
  vi.mocked(mandateApi.commitHandover).mockReset().mockResolvedValue({} as never);
});

afterEach(cleanup);

describe("HandoverPage", () => {
  it("refuse l'accès sans les deux permissions", () => {
    allowed = false;
    renderPage();
    expect(
      screen.getByText(/Vous n'avez pas les permissions nécessaires/),
    ).toBeInTheDocument();
    expect(mandateApi.handoverContext).not.toHaveBeenCalled();
  });

  it("pendant le chargement : la carte et son tableau, une seule annonce", async () => {
    localStorage.clear();
    vi.mocked(mandateApi.handoverContext).mockImplementation(() => new Promise<never>(() => {}));
    renderPage();

    const titre = await screen.findByRole("heading", { name: /^Futurs mandats/ });
    expect(screen.getAllByText("Chargement…")).toHaveLength(1);
    // La vraie carte, avec sa barre d'outils et les en-têtes du tableau.
    const carte = titre.closest<HTMLElement>('[data-slot="card"]')!;
    expect(within(carte).getByRole("searchbox", { name: "Rechercher par nom" })).toBeInTheDocument();
    const enTetes = within(carte)
      .getAllByRole("columnheader")
      .map((th) => th.textContent);
    expect(enTetes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Mandat actuel —\s*$/),
        "Membre",
        "Décision",
        "Statut prévu",
      ]),
    );
    // Rien qui affirme une année ou un décompte encore inconnus.
    expect(carte).not.toHaveTextContent(/traitées/);
  });

  it("affiche une colonne choisie dans le sélecteur de colonnes", async () => {
    localStorage.clear();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Ada Lovelace" });
    expect(screen.queryByRole("columnheader", { name: "E-mail" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Colonnes/ }));
    await user.click(await screen.findByRole("checkbox", { name: "E-mail" }));

    expect(await screen.findByRole("columnheader", { name: "E-mail" })).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
  });

  it("refuse d'enregistrer tant que des lignes ne sont pas traitées", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Ada Lovelace" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Enregistrer" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(
      screen.getByText(
        "2 lignes non traitées : chaque personne doit être marquée avant l'enregistrement.",
      ),
    ).toBeInTheDocument();
    expect(mandateApi.previewHandover).not.toHaveBeenCalled();
  });

  it("propose alumni, pas désactivé, au départ de l'admin lui-même", async () => {
    // Bob, jamais au CA, est ici le compte connecté : se désactiver reste possible, mais choisi.
    vi.mocked(mandateApi.handoverContext).mockResolvedValue({
      ...CONTEXT,
      rows: CONTEXT.rows.map((row) => (row.member_id === "m2" ? { ...row, member_id: "me" } : row)),
    } as HandoverContextResponse);
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Bob Martin" });

    await user.click(within(decisionGroup("Bob Martin")).getByRole("button", { name: "Départ" }));
    expect(screen.getByRole("combobox", { name: "Statut prévu de Bob Martin" })).toHaveTextContent(
      "Alumni",
    );
  });

  it("enregistre la passation après le récapitulatif", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Ada Lovelace" });
    expect(screen.getByText("0 / 2 traitées")).toBeInTheDocument();

    await user.click(within(decisionGroup("Ada Lovelace")).getByRole("button", { name: "Conserver" }));
    await user.click(within(decisionGroup("Bob Martin")).getByRole("button", { name: "Départ" }));
    expect(screen.getByText("2 / 2 traitées")).toBeInTheDocument();
    // Départ d'une personne qui n'a jamais été au CA : désactivée par défaut.
    expect(screen.getByRole("combobox", { name: "Statut prévu de Bob Martin" })).toHaveTextContent(
      "Désactivé",
    );

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    const expected = {
      target_year: "2027-2028",
      decisions: [
        { mandate_id: "md1", decision: "keep", position_id: null, planned_status: "active" },
        { mandate_id: "md2", decision: "leave", position_id: null, planned_status: "disabled" },
      ],
      additions: [],
    };
    await waitFor(() => expect(mandateApi.previewHandover).toHaveBeenCalledWith(expected));

    const dialog = await screen.findByRole("alertdialog", {
      name: "Récapitulatif de la passation — 2027-2028",
    });
    expect(within(dialog).getByText("Mandats conservés")).toBeInTheDocument();
    expect(within(dialog).getByText("Départs — autres statuts")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Confirmer et enregistrer" }));

    await waitFor(() => expect(mandateApi.commitHandover).toHaveBeenCalledWith(expected));
    expect(await screen.findByRole("dialog", { name: "Passation enregistrée" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retour aux mandats" }));
    expect(await screen.findByText("Page des mandats")).toBeInTheDocument();
  });

  it("garde le récapitulatif ouvert et affiche l'erreur si l'enregistrement échoue", async () => {
    vi.mocked(mandateApi.commitHandover).mockRejectedValue(
      new ErreurApi(409, "handover_conflict", "Le plan de passation a changé.", null),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Ada Lovelace" });

    await user.click(within(decisionGroup("Ada Lovelace")).getByRole("button", { name: "Conserver" }));
    await user.click(within(decisionGroup("Bob Martin")).getByRole("button", { name: "Conserver" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    const dialog = await screen.findByRole("alertdialog", {
      name: "Récapitulatif de la passation — 2027-2028",
    });
    await user.click(within(dialog).getByRole("button", { name: "Confirmer et enregistrer" }));

    expect(await within(dialog).findByText("Le plan de passation a changé.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Passation enregistrée" })).not.toBeInTheDocument();
  });

  it("verrouille la confirmation quand le plan porte une erreur bloquante", async () => {
    vi.mocked(mandateApi.previewHandover).mockResolvedValue({
      ...PLAN,
      errors: ["Un mandat 2027-2028 existe déjà pour Bob Martin."],
      can_commit: false,
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("link", { name: "Ada Lovelace" });

    await user.click(within(decisionGroup("Ada Lovelace")).getByRole("button", { name: "Conserver" }));
    await user.click(within(decisionGroup("Bob Martin")).getByRole("button", { name: "Départ" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    const dialog = await screen.findByRole("alertdialog", {
      name: "Récapitulatif de la passation — 2027-2028",
    });
    expect(
      within(dialog).getByText("Un mandat 2027-2028 existe déjà pour Bob Martin."),
    ).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "Confirmer et enregistrer" });
    await user.click(confirm);
    expect(mandateApi.commitHandover).not.toHaveBeenCalled();
  });
});
