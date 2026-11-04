import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberDetailPage } from "./MemberDetailPage";
import { membersApi } from "../../api/members";
import { ErreurApi } from "@etic-insa/auth";
import { mandateApi } from "../../api/mandate";
import type { MemberDetail } from "../../types/api";

const auth = vi.hoisted(() => ({ permissions: new Set<string>() }));
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: (code: string) => auth.permissions.has(code),
    me: { member_id: "moi" },
    photoVersion: 0,
    bumpPhotoVersion: vi.fn(),
  }),
}));
vi.mock("../../api/members", () => ({
  membersApi: {
    get: vi.fn(),
    update: vi.fn(),
    disable: vi.fn(),
    remove: vi.fn(),
    cancelScheduledStatus: vi.fn(),
    assignGroup: vi.fn(),
    removeGroup: vi.fn(),
  },
}));
vi.mock("../../api/mandate", () => ({
  mandateApi: { deleteMandate: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock("../../hooks/useMandate", () => ({
  useMandateYears: () => ({ data: { current: "2026-2027" } }),
}));
// La photo se lit par une requête authentifiée, sans objet ici.
vi.mock("../../components/Avatar", () => ({ Avatar: () => null, AVATAR_SIZE: 64 }));

const MEMBRE = {
  id: "m1",
  email: "ada@etic-insa.com",
  first_name: "Ada",
  last_name: "Lovelace",
  gender: "female",
  phone: "+33612345678",
  birth_date: null,
  role: null,
  status: "active",
  account_type: "person",
  is_superadmin: false,
  email_verified: true,
  created_at: "2026-09-01T10:00:00Z",
  last_login_at: null,
  hubspot_id: null,
  slack_id: null,
  notes: "Une note",
  profile_picture_url: null,
  membership_form_url: null,
  groups: ["bureau", "dsi"],
  group_names: { bureau: "Bureau", dsi: "DSI" },
  inherited_groups: [{ code: "dsi", name: "DSI", position_name: "Responsable DSI" }],
  permissions: ["eticmembers.members.read"],
  mandates: [
    {
      id: "md1",
      position: "Responsable DSI",
      position_id: "p1",
      mandate_year: "2026-2027",
      is_board: true,
    },
  ],
} as unknown as MemberDetail;

const TOUS_DROITS = [
  "eticmembers.members.read",
  "eticmembers.members.manage",
  "eticmembers.access.manage",
  "eticmembers.org.manage",
];

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={["/members/m1"]}>
      <Routes>
        <Route path="/members/:id" element={<MemberDetailPage />} />
        <Route path="/members" element={<p>Liste des membres</p>} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

beforeEach(() => {
  auth.permissions = new Set(TOUS_DROITS);
  vi.mocked(membersApi.get).mockReset().mockResolvedValue(MEMBRE);
  vi.mocked(membersApi.remove).mockReset().mockResolvedValue(undefined);
  vi.mocked(membersApi.disable).mockReset().mockResolvedValue({} as never);
  vi.mocked(membersApi.removeGroup).mockReset().mockResolvedValue({} as never);
});

afterEach(() => cleanup());

describe("MemberDetailPage", () => {
  it("affiche l'identité, les mandats, les groupes et les notes", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Comptes membres" })).toHaveAttribute("href", "/members");
    expect(screen.getByText("Actif")).toBeInTheDocument();
    expect(screen.getByText("Jamais connecté")).toBeInTheDocument();
    // Le poste de l'année en cours, sous le nom, et dans la frise.
    expect(screen.getAllByText("Responsable DSI").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Année en cours")).toBeInTheDocument();

    const groupes = screen.getByRole("list", { name: "Groupes du membre" });
    expect(within(groupes).getByText("Bureau")).toBeInTheDocument();
    // Le groupe imposé par le poste est verrouillé, et dit pourquoi.
    expect(
      within(groupes).getByText(/imposé par le poste « Responsable DSI » et également assigné/),
    ).toBeInTheDocument();
    expect(within(groupes).queryByRole("button", { name: "Retirer le groupe DSI" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Notes" })).toBeInTheDocument();
  });

  it("distingue les mandats passés, en cours et à venir", async () => {
    const mandat = (id: string, mandate_year: string) => ({
      id,
      position: "Membre DSI",
      position_id: "p2",
      mandate_year,
      is_board: false,
    });
    vi.mocked(membersApi.get).mockResolvedValue({
      ...MEMBRE,
      mandates: [
        mandat("md0", "2025-2026"),
        mandat("md1", "2026-2027"),
        // Préparé par la passation : l'année d'après n'est pas « passée ».
        mandat("md2", "2027-2028"),
      ],
    } as MemberDetail);
    renderPage();
    const frise = await screen.findByRole("list", { name: "Mandats par année" });
    const annees = within(frise).getAllByRole("listitem");
    expect(within(annees[0]).getByText("2027-2028")).toBeInTheDocument();
    expect(within(annees[0]).getByText("Mandat à venir")).toBeInTheDocument();
    expect(within(annees[1]).getByText("Année en cours")).toBeInTheDocument();
    expect(within(annees[2]).getByText("Mandat passé")).toBeInTheDocument();
  });

  it("retire un groupe direct", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Retirer le groupe Bureau" }));
    await waitFor(() => expect(membersApi.removeGroup).toHaveBeenCalledWith("m1", "bureau"));
  });

  it("supprime un mandat après confirmation", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Supprimer ce mandat" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le mandat" });
    expect(
      within(dialogue).getByText("Supprimer le mandat « Responsable DSI » pour 2026-2027 ?"),
    ).toBeInTheDocument();
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(mandateApi.deleteMandate).toHaveBeenCalledWith("md1"));
  });

  it("en lecture seule, ne propose aucune action", async () => {
    auth.permissions = new Set(["eticmembers.members.read"]);
    renderPage();
    await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" });
    for (const name of [
      "Modifier",
      "Désactiver",
      "Plus d'actions",
      "Ajouter des groupes",
      "Ajouter un mandat",
      "Modifier la photo de profil",
      "Retirer le groupe Bureau",
      "Supprimer ce mandat",
    ]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByText("Bulletin d'adhésion (PDF)")).not.toBeInTheDocument();
  });

  it("désactive après confirmation", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Désactiver" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Désactiver le membre" });
    await user.click(within(dialogue).getByRole("button", { name: "Désactiver" }));
    await waitFor(() => expect(membersApi.disable).toHaveBeenCalledWith("m1"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("annonce le statut programmé par la passation et l'annule après confirmation", async () => {
    vi.mocked(membersApi.get).mockResolvedValue({
      ...MEMBRE,
      scheduled_status: { target_status: "disabled", apply_on: "2027-09-01" },
    });
    vi.mocked(membersApi.cancelScheduledStatus).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(/Passera « Désactivé » le/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    const dialogue = await screen.findByRole("alertdialog", {
      name: "Annuler le changement de statut programmé",
    });
    expect(within(dialogue).getByText(/Ada Lovelace ne passera pas « Désactivé » le/)).toBeInTheDocument();
    await user.click(within(dialogue).getByRole("button", { name: "Annuler le changement" }));
    await waitFor(() => expect(membersApi.cancelScheduledStatus).toHaveBeenCalledWith("m1"));
  });

  it("sur sa propre fiche, ne laisse ni désactiver ni supprimer, et dit pourquoi", async () => {
    vi.mocked(membersApi.get).mockResolvedValue({ ...MEMBRE, id: "moi" });
    const user = userEvent.setup();
    renderPage();
    const desactiver = await screen.findByRole("button", { name: "Désactiver" });
    expect(desactiver).toHaveAttribute("aria-disabled", "true");
    expect(desactiver).toHaveAccessibleDescription(/votre propre compte/);
    await user.click(desactiver);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Plus d'actions" }));
    const supprimer = await screen.findByRole("menuitem", { name: /Supprimer ce membre/ });
    expect(supprimer).toHaveAttribute("aria-disabled", "true");
    expect(supprimer).toHaveTextContent(/Vous ne pouvez pas supprimer votre propre compte/);
  });

  it("supprime après confirmation et revient à la liste", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Plus d'actions" }));
    await user.click(await screen.findByRole("menuitem", { name: /Supprimer ce membre/ }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le membre" });
    expect(within(dialogue).getByText(/Cette action est irréversible/)).toBeInTheDocument();
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    expect(await screen.findByText("Liste des membres")).toBeInTheDocument();
    expect(membersApi.remove).toHaveBeenCalledWith("m1");
  });

  it("garde le dialogue ouvert et affiche l'erreur si la suppression échoue", async () => {
    const user = userEvent.setup();
    vi.mocked(membersApi.remove).mockRejectedValueOnce(
      new ErreurApi(409, "conflict", "Impossible de supprimer le dernier superadmin.", null),
    );
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Plus d'actions" }));
    await user.click(await screen.findByRole("menuitem", { name: /Supprimer ce membre/ }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le membre" });
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    expect(
      await within(dialogue).findByText("Impossible de supprimer le dernier superadmin."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Liste des membres")).not.toBeInTheDocument();
  });

  it("pendant le chargement, annonce un seul statut, sans retour à la liste", () => {
    vi.mocked(membersApi.get).mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Chargement…");
    expect(screen.queryByText("Retour à la liste")).not.toBeInTheDocument();
  });

  it("pendant le chargement, ne réserve de place aux boutons que pour qui les verra", () => {
    vi.mocked(membersApi.get).mockReturnValue(new Promise(() => {}));
    const barres = () => document.querySelectorAll('[data-slot="skeleton"]').length;
    const zone = () => document.querySelector("[aria-hidden][inert]") as HTMLElement;
    renderPage();
    // Les vrais titres et libellés, et les boutons connus d'avance.
    expect(zone()).toHaveTextContent("Historique des mandats");
    expect(zone()).toHaveTextContent("Ajouter des groupes");
    const avecDroits = barres();
    cleanup();

    auth.permissions = new Set(["eticmembers.members.read"]);
    renderPage();
    expect(zone()).toHaveTextContent("Historique des mandats");
    expect(zone()).not.toHaveTextContent("Ajouter des groupes");
    expect(zone()).not.toHaveTextContent("Ajouter un mandat");
    expect(barres()).toBeLessThan(avecDroits);
  });

  it("dit qu'un membre est introuvable, sans Réessayer, avec le retour à la liste", async () => {
    vi.mocked(membersApi.get).mockRejectedValueOnce(
      new ErreurApi(404, "not_found", "Not found", null),
    );
    renderPage();
    expect(await screen.findByText("Membre introuvable.")).toBeInTheDocument();
    expect(screen.getByText("Retour à la liste").closest("a")).toHaveAttribute("href", "/members");
    expect(screen.queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
  });

  it("affiche l'erreur de chargement, avec Réessayer et le retour à la liste", async () => {
    const user = userEvent.setup();
    vi.mocked(membersApi.get).mockRejectedValueOnce(
      new ErreurApi(500, "internal_error", "Erreur serveur", null),
    );
    renderPage();
    expect(await screen.findByText("Erreur serveur")).toBeInTheDocument();
    expect(screen.getByText("Retour à la liste").closest("a")).toHaveAttribute("href", "/members");
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Ada Lovelace" })).toBeInTheDocument();
  });
});
