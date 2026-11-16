import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberListView } from "./MemberListView";
import { membersApi } from "../../api/members";
import { ErreurApi } from "@etic-insa/auth";
import type { Member } from "../../types/api";

const ME = "00000000-0000-0000-0000-000000000001";

// Toutes les permissions, sauf celles que le test retire.
const permissionsRetirees = new Set<string>();
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    me: { member_id: ME },
    hasPermission: (code: string) => !permissionsRetirees.has(code),
  }),
}));
vi.mock("../../api/members", () => ({
  membersApi: {
    list: vi.fn(),
    bulkRemove: vi.fn(),
    bulkSetStatus: vi.fn(),
    previewMatching: vi.fn(),
    removeMatching: vi.fn(),
    setStatusMatching: vi.fn(),
    create: vi.fn(),
  },
}));
vi.mock("../../api/groups", () => ({
  groupsApi: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));

function member(id: string, first: string, last: string, extra: Partial<Member> = {}): Member {
  return {
    id,
    email: `${first.toLowerCase()}@example.com`,
    email_verified: true,
    first_name: first,
    last_name: last,
    gender: null,
    phone: null,
    birth_date: null,
    status: "active",
    account_type: "person",
    role: null,
    hubspot_id: null,
    slack_id: null,
    created_at: "2026-09-01T10:00:00Z",
    last_login_at: null,
    is_superadmin: false,
    is_protected: false,
    current_positions: [],
    ...extra,
  };
}

const ADA = member("11111111-1111-1111-1111-111111111111", "Ada", "Lovelace");
const ALAN = member("22222222-2222-2222-2222-222222222222", "Alan", "Turing");
const SELF = member(ME, "Moi", "Même");
const BOB = member("44444444-4444-4444-4444-444444444444", "Bob", "Désactivé", {
  status: "disabled",
});
const PROTEGE = member("33333333-3333-3333-3333-333333333333", "Grace", "Hopper", {
  is_protected: true,
});

function FicheStub() {
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <>
      <p>Fiche {id}</p>
      <button onClick={() => navigate(-1)}>Retour</button>
    </>
  );
}

function renderView() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={["/members"]}>
      <Routes>
        <Route
          path="/members"
          element={
            <MemberListView
              accountType="person"
              title="Comptes membres"
              createLabel="Ajouter un membre"
            />
          }
        />
        <Route path="/members/:id" element={<FicheStub />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

beforeEach(() => {
  localStorage.clear();
  permissionsRetirees.clear();
  vi.mocked(membersApi.list)
    .mockReset()
    .mockResolvedValue({ items: [ADA, ALAN, SELF], total: 3, limit: 25, offset: 0 });
  vi.mocked(membersApi.bulkRemove).mockReset().mockResolvedValue({ deleted: 2 } as never);
  vi.mocked(membersApi.bulkSetStatus).mockReset().mockResolvedValue({ changed: 1 } as never);
  vi.mocked(membersApi.previewMatching).mockReset().mockResolvedValue({
    matched: 30,
    affected: 28,
    excluded_self: true,
    excluded_protected: 1,
  });
  vi.mocked(membersApi.removeMatching).mockReset().mockResolvedValue({ deleted: 28 } as never);
  vi.mocked(membersApi.setStatusMatching).mockReset().mockResolvedValue({ changed: 28 } as never);
});

function listOf(...items: Member[]) {
  vi.mocked(membersApi.list).mockResolvedValue({ items, total: items.length, limit: 25, offset: 0 });
}

async function check(user: ReturnType<typeof userEvent.setup>, ...members: Member[]) {
  for (const m of members) {
    await user.click(
      await screen.findByRole("checkbox", { name: `Sélectionner ${m.first_name} ${m.last_name}` }),
    );
  }
}

/** A list longer than its page: « Sélectionner les N membres » becomes possible. */
function listOfThirty() {
  vi.mocked(membersApi.list).mockResolvedValue({
    items: [ADA, ALAN, SELF],
    total: 30,
    limit: 25,
    offset: 0,
  });
}

async function selectAllMatching(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("checkbox", { name: "Sélectionner tous les membres de la page" }),
  );
  // La proposition est dans le menu « … » de la barre d'actions.
  await user.click(await screen.findByRole("button", { name: "Plus d'actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Sélectionner les 30 membres" }));
  // Annoncé aussi aux lecteurs d'écran (région live) : deux nœuds.
  expect((await screen.findAllByText("Les 30 membres sont sélectionnés.")).length).toBeGreaterThan(
    0,
  );
}

afterEach(() => cleanup());

describe("MemberListView", () => {
  it("liste les membres, avec un lien vers chaque fiche", async () => {
    renderView();
    const lien = await screen.findByRole("link", { name: "Ada Lovelace" });
    expect(lien).toHaveAttribute("href", `/members/${ADA.id}`);
    expect(screen.getByRole("table", { name: "Comptes membres" })).toBeInTheDocument();
  });

  it("si le premier chargement échoue : le bandeau, sans barre de chargement ni compteur", async () => {
    vi.mocked(membersApi.list).mockRejectedValue(
      new ErreurApi(500, "server_error", "Panne du serveur", null),
    );
    renderView();
    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    expect(document.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 membre/)).not.toBeInTheDocument();
  });

  it("trie côté serveur au clic sur un en-tête", async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText("Ada Lovelace");
    expect(membersApi.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort_by: "created_at", sort_dir: "desc", status: "active" }),
      expect.anything(),
    );
    await user.click(screen.getByRole("button", { name: /^Nom/ }));
    await waitFor(() =>
      expect(membersApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort_by: "name", sort_dir: "asc", offset: 0 }),
        expect.anything(),
      ),
    );
  });

  it("ouvre la fiche au clic sur la ligne", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByText("ada@example.com"));
    expect(await screen.findByText(`Fiche ${ADA.id}`)).toBeInTheDocument();
  });

  it("retrouve recherche, tri et page au retour d'une fiche", async () => {
    const user = userEvent.setup();
    vi.mocked(membersApi.list).mockResolvedValue({
      items: [ADA, ALAN, SELF],
      total: 60,
      limit: 25,
      offset: 0,
    });
    renderView();
    await user.type(await screen.findByRole("searchbox"), "ada");
    // Recopiée après la pause de frappe, la recherche ramène en première page : l'attendre.
    await waitFor(() =>
      expect(membersApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "ada" }),
        expect.anything(),
      ),
    );
    await user.click(screen.getByRole("button", { name: /^Nom/ }));
    await user.click(screen.getByRole("button", { name: "Page 2" }));
    const attendu = expect.objectContaining({
      search: "ada",
      sort_by: "name",
      sort_dir: "asc",
      offset: 25,
    });
    await waitFor(() =>
      expect(membersApi.list).toHaveBeenLastCalledWith(attendu, expect.anything()),
    );

    await user.click(screen.getByText("ada@example.com"));
    await user.click(await screen.findByRole("button", { name: "Retour" }));

    expect(await screen.findByRole("searchbox")).toHaveValue("ada");
    expect(membersApi.list).toHaveBeenLastCalledWith(attendu, expect.anything());
  });

  it("laisse sélectionner son propre compte, mais la suppression le refuse et propose de le retirer", async () => {
    const user = userEvent.setup();
    renderView();
    await check(user, ADA, SELF);
    await user.click(screen.getByRole("button", { name: "Supprimer" }));

    const refus = await screen.findByRole("alertdialog", { name: "Suppression impossible" });
    expect(refus).toHaveTextContent(
      "Votre propre compte fait partie de la sélection : il ne peut pas faire partie d'une suppression groupée.",
    );
    // Pas de liste qui répéterait la description.
    expect(within(refus).queryByRole("list")).not.toBeInTheDocument();
    await user.click(within(refus).getByRole("button", { name: "Le retirer de la sélection" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByRole("checkbox", { name: "Sélectionner Moi Même" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sélectionner Ada Lovelace" })).toBeChecked();
    expect(membersApi.bulkRemove).not.toHaveBeenCalled();
  });

  it("refuse un compte protégé sans la permission critique, pas avec", async () => {
    listOf(ADA, PROTEGE);
    permissionsRetirees.add("eticmembers.critical.manage");
    const user = userEvent.setup();
    renderView();
    await check(user, ADA, PROTEGE);
    await user.click(screen.getByRole("button", { name: "Désactiver" }));
    const refus = await screen.findByRole("alertdialog", { name: "Désactivation impossible" });
    expect(refus).toHaveTextContent(/Un compte protégé .* requiert la permission critique/);
    expect(within(refus).getByRole("list", { name: "Comptes protégés" })).toHaveTextContent("Grace Hopper");

    cleanup();
    permissionsRetirees.clear();
    renderView();
    await check(user, ADA, PROTEGE);
    await user.click(screen.getByRole("button", { name: "Désactiver" }));
    expect(
      await screen.findByRole("alertdialog", { name: "Désactiver plusieurs membres" }),
    ).toBeInTheDocument();
  });

  it("désactive seulement ceux qui ne le sont pas, sans jamais basculer les autres", async () => {
    listOf(ADA, BOB);
    const user = userEvent.setup();
    renderView();
    await check(user, ADA, BOB);
    await user.click(screen.getByRole("button", { name: "Désactiver" }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Désactiver le membre" });
    expect(dialogue).toHaveTextContent("Désactiver Ada Lovelace ?");
    expect(dialogue).toHaveTextContent("1 compte, déjà désactivé, reste tel quel.");
    await user.click(within(dialogue).getByRole("button", { name: "Désactiver" }));

    await waitFor(() =>
      expect(membersApi.bulkSetStatus).toHaveBeenCalledWith([ADA.id], "disabled"),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("refuse aussi de désactiver son propre compte", async () => {
    const user = userEvent.setup();
    renderView();
    await check(user, ADA, SELF);
    await user.click(screen.getByRole("button", { name: "Désactiver" }));

    const refus = await screen.findByRole("alertdialog", { name: "Désactivation impossible" });
    expect(refus).toHaveTextContent(
      "Votre propre compte fait partie de la sélection : il ne peut pas faire partie d'une désactivation groupée.",
    );
    expect(membersApi.bulkSetStatus).not.toHaveBeenCalled();
  });

  it("demande la saisie du nombre pour désactiver plusieurs membres", async () => {
    const user = userEvent.setup();
    renderView();
    await check(user, ADA, ALAN);
    await user.click(screen.getByRole("button", { name: "Désactiver" }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Désactiver plusieurs membres" });
    const confirmer = within(dialogue).getByRole("button", { name: "Désactiver" });
    expect(confirmer).toHaveAttribute("aria-disabled", "true");
    // La consigne donne le nombre à saisir.
    const saisie = within(dialogue).getByRole("textbox", {
      name: "Pour confirmer, saisissez « 2 », le nombre de membres à désactiver",
    });
    await user.type(saisie, "2");
    await user.click(confirmer);
    await waitFor(() =>
      expect(membersApi.bulkSetStatus).toHaveBeenCalledWith([ADA.id, ALAN.id], "disabled"),
    );
  });

  it("réactive les membres désactivés de la sélection", async () => {
    listOf(ADA, BOB);
    const user = userEvent.setup();
    renderView();
    await check(user, BOB, ADA);
    await user.click(screen.getByRole("button", { name: "Réactiver" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Réactiver le membre" });
    expect(dialogue).toHaveTextContent("1 compte, non désactivé, reste tel quel.");
    await user.click(within(dialogue).getByRole("button", { name: "Réactiver" }));
    await waitFor(() => expect(membersApi.bulkSetStatus).toHaveBeenCalledWith([BOB.id], "active"));
  });

  it("ne propose que les actions qui changent quelqu'un", async () => {
    const user = userEvent.setup();
    renderView();
    await check(user, ADA);
    // Personne de désactivé dans la sélection : rien à réactiver.
    expect(screen.getByRole("button", { name: "Désactiver" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Réactiver" })).not.toBeInTheDocument();
  });

  it("supprime plusieurs membres après la saisie de leur nombre", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole("checkbox", { name: "Sélectionner Ada Lovelace" }));
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner Alan Turing" }));
    await user.click(screen.getByRole("button", { name: "Supprimer" }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer plusieurs membres" });
    const confirmer = within(dialogue).getByRole("button", { name: "Supprimer définitivement" });
    expect(confirmer).toHaveAttribute("aria-disabled", "true");
    await user.type(within(dialogue).getByRole("textbox"), "2");
    await user.click(confirmer);

    await waitFor(() => expect(membersApi.bulkRemove).toHaveBeenCalledWith([ADA.id, ALAN.id]));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("ne propose pas « tous les membres » quand la liste tient dans la page", async () => {
    const user = userEvent.setup();
    renderView();
    await user.click(
      await screen.findByRole("checkbox", { name: "Sélectionner tous les membres de la page" }),
    );
    // Sans proposition ni action secondaire, le menu « … » n'est même pas affiché.
    expect(screen.queryByRole("button", { name: "Plus d'actions" })).not.toBeInTheDocument();
  });

  it("supprime tous les membres de la liste par ses filtres, avec le nombre attendu", async () => {
    listOfThirty();
    const user = userEvent.setup();
    renderView();
    await selectAllMatching(user);
    // La barre d'actions compte le total de la liste, pas la page.
    expect(screen.getAllByText("30 membres sélectionnés").length).toBeGreaterThan(0);
    // L'aperçu n'est demandé qu'au clic, pour l'action choisie.
    expect(membersApi.previewMatching).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Supprimer" }));
    expect(membersApi.previewMatching).toHaveBeenLastCalledWith(
      { account_type: "person", status: "active" },
      "delete",
    );
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer plusieurs membres" });
    // Ce qui est visé, et ce qui ne l'est pas.
    expect(dialogue).toHaveTextContent("30 membres correspondent aux filtres : statut « Actif »");
    expect(dialogue).toHaveTextContent(
      "Exclus, ils ne seront pas supprimés : votre propre compte ; 1 compte protégé",
    );
    // La barre compte toute la liste (30) : le nombre à saisir, lui, est dit.
    expect(dialogue).toHaveTextContent("28 membres seront supprimés.");

    const confirmer = within(dialogue).getByRole("button", { name: "Supprimer définitivement" });
    // Le nombre de la page ne suffit pas : c'est le total qui est exigé.
    await user.type(within(dialogue).getByRole("textbox"), "2");
    expect(confirmer).toHaveAttribute("aria-disabled", "true");
    await user.type(within(dialogue).getByRole("textbox"), "8");
    await user.click(confirmer);

    await waitFor(() =>
      expect(membersApi.removeMatching).toHaveBeenCalledWith(
        { account_type: "person", status: "active" },
        28,
      ),
    );
    expect(membersApi.bulkRemove).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("garde le message du serveur quand la liste a changé entre-temps", async () => {
    listOfThirty();
    vi.mocked(membersApi.removeMatching).mockRejectedValue(
      new Error("La liste a changé depuis l'affichage."),
    );
    const user = userEvent.setup();
    renderView();
    await selectAllMatching(user);
    await user.click(screen.getByRole("button", { name: "Supprimer" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer plusieurs membres" });
    await user.type(within(dialogue).getByRole("textbox"), "28");
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer définitivement" }));
    expect(await within(dialogue).findByText(/La liste a changé/)).toBeInTheDocument();
  });

  it("désactive tous les membres de la liste par ses filtres, en disant combien", async () => {
    listOfThirty();
    vi.mocked(membersApi.previewMatching).mockResolvedValue({
      matched: 30,
      affected: 27,
      excluded_self: true,
      excluded_protected: 1,
    });
    const user = userEvent.setup();
    renderView();
    await selectAllMatching(user);
    // Liste filtrée sur « Actif » : rien à réactiver.
    expect(screen.queryByRole("button", { name: "Réactiver" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Désactiver" }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Désactiver plusieurs membres" });
    expect(membersApi.previewMatching).toHaveBeenLastCalledWith(
      { account_type: "person", status: "active" },
      "disable",
    );
    expect(dialogue).toHaveTextContent("27 membres seront désactivés.");
    // Son propre compte est exclu, comme pour toute désactivation.
    expect(dialogue).toHaveTextContent(
      "Exclus, ils ne seront pas désactivés : votre propre compte ; 1 compte protégé",
    );
    expect(within(dialogue).queryByRole("alert")).not.toBeInTheDocument();
    await user.type(within(dialogue).getByRole("textbox"), "27");
    await user.click(within(dialogue).getByRole("button", { name: "Désactiver" }));
    await waitFor(() =>
      expect(membersApi.setStatusMatching).toHaveBeenCalledWith(
        { account_type: "person", status: "active" },
        "disabled",
        27,
      ),
    );
  });

  it("redemande l'aperçu et le nombre à saisir quand le serveur répond que le nombre a changé", async () => {
    listOfThirty();
    vi.mocked(membersApi.removeMatching).mockRejectedValueOnce(
      new ErreurApi(409, "conflict", "La liste a changé depuis l'affichage.", {
        reason: "count_mismatch",
        expected_count: 28,
        actual_count: 27,
      }),
    );
    const user = userEvent.setup();
    renderView();
    await selectAllMatching(user);
    await user.click(screen.getByRole("button", { name: "Supprimer" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer plusieurs membres" });
    // Un membre est parti entre l'aperçu et la confirmation.
    vi.mocked(membersApi.previewMatching).mockResolvedValue({
      matched: 29,
      affected: 27,
      excluded_self: true,
        excluded_protected: 1,
    });
    await user.type(within(dialogue).getByRole("textbox"), "28");
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer définitivement" }));

    const relance = await screen.findByRole("alertdialog", { name: "Supprimer plusieurs membres" });
    expect(
      await within(relance).findByText(/Le nombre de comptes concernés a changé : 27 au lieu de 28/),
    ).toBeInTheDocument();
    expect(relance).toHaveTextContent("29 membres correspondent");
    // La saisie est vidée : l'ancien nombre ne repart pas.
    const saisie = within(relance).getByRole("textbox");
    expect(saisie).toHaveValue("");
    const confirmer = within(relance).getByRole("button", { name: "Supprimer définitivement" });
    await user.type(saisie, "28");
    expect(confirmer).toHaveAttribute("aria-disabled", "true");
    await user.clear(saisie);
    await user.type(saisie, "27");
    await user.click(confirmer);

    await waitFor(() =>
      expect(membersApi.removeMatching).toHaveBeenLastCalledWith(
        { account_type: "person", status: "active" },
        27,
      ),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("dit qu'il n'y a plus rien à supprimer quand le nombre a changé jusqu'à zéro", async () => {
    listOfThirty();
    vi.mocked(membersApi.removeMatching).mockRejectedValueOnce(
      new ErreurApi(409, "conflict", "La liste a changé depuis l'affichage.", {
        reason: "count_mismatch",
      }),
    );
    const user = userEvent.setup();
    renderView();
    await selectAllMatching(user);
    await user.click(screen.getByRole("button", { name: "Supprimer" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer plusieurs membres" });
    vi.mocked(membersApi.previewMatching).mockResolvedValue({
      matched: 2,
      affected: 0,
      excluded_self: true,
        excluded_protected: 1,
    });
    await user.type(within(dialogue).getByRole("textbox"), "28");
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer définitivement" }));

    expect(
      await screen.findByRole("alertdialog", { name: "Aucun membre à supprimer" }),
    ).toBeInTheDocument();
    expect(membersApi.removeMatching).toHaveBeenCalledTimes(1);
  });

  it("le statut par défaut, « Actif », n'est pas un filtre à réinitialiser ; Réinitialiser y revient", async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText("Ada Lovelace");
    expect(screen.queryByRole("button", { name: /Réinitialiser/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Filtrer par statut" }));
    await user.click(await screen.findByRole("option", { name: "Tous les statuts" }));
    await waitFor(() =>
      expect(membersApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: undefined }),
        expect.anything(),
      ),
    );

    await user.click(screen.getByRole("button", { name: /Réinitialiser/ }));
    await waitFor(() =>
      expect(membersApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "active" }),
        expect.anything(),
      ),
    );
    expect(screen.queryByRole("button", { name: /Réinitialiser/ })).not.toBeInTheDocument();
  });

  it("oublie « tous les membres » quand un filtre change", async () => {
    listOfThirty();
    const user = userEvent.setup();
    renderView();
    await selectAllMatching(user);

    await user.type(screen.getByRole("searchbox", { name: "Rechercher" }), "ada");
    await waitFor(() =>
      expect(membersApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "ada" }),
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(screen.queryAllByText("Les 30 membres sont sélectionnés.")).toHaveLength(0),
    );
    expect(
      screen.getByRole("checkbox", { name: "Sélectionner tous les membres de la page" }),
    ).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Supprimer" })).not.toBeInTheDocument();
  });
});
