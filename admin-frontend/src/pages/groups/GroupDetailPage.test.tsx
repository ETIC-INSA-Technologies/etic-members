import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupDetailPage } from "./GroupDetailPage";
import { groupsApi } from "../../api/groups";
import { ErreurApi } from "@etic-insa/auth";
import type { Group } from "../../types/api";

let superadmin = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => true, isSuperadmin: superadmin, me: { member_id: "x" } }),
}));
vi.mock("../../api/groups", () => ({
  groupsApi: {
    list: vi.fn(),
    members: vi.fn(),
    permissions: vi.fn(),
    remove: vi.fn(),
    removePermission: vi.fn(),
    update: vi.fn(),
    assignPermission: vi.fn(),
  },
}));

const GROUPE: Group = {
  id: "g1",
  code: "bureau",
  name: "Bureau",
  description: "Le bureau de l'association",
  is_system: false,
  is_core: false,
  created_at: "2026-09-01T10:00:00Z",
  updated_at: "2026-09-01T10:00:00Z",
};

function renderPage(groupe: Group = GROUPE) {
  vi.mocked(groupsApi.list).mockResolvedValue({ items: [groupe] } as never);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={[`/groups/${groupe.id}`]}>
      <Routes>
        <Route path="/groups/:id" element={<GroupDetailPage />} />
        <Route path="/groups" element={<p>Liste des groupes</p>} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

beforeEach(() => {
  superadmin = true;
  vi.mocked(groupsApi.members).mockReset().mockResolvedValue({
    items: [
      {
        id: "m1",
        email: "ada@example.com",
        first_name: "Ada",
        last_name: "Lovelace",
        status: "active",
        account_type: "person",
        role: null,
      },
    ],
    total: 1,
  } as never);
  vi.mocked(groupsApi.permissions)
    .mockReset()
    .mockResolvedValue({ items: [{ id: "p1", code: "eticmembers.members.read", name: "" }] } as never);
  vi.mocked(groupsApi.remove).mockReset();
  vi.mocked(groupsApi.removePermission).mockReset().mockResolvedValue({} as never);
});

afterEach(() => cleanup());

describe("GroupDetailPage", () => {
  it("affiche le groupe, ses permissions et ses membres", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "Bureau" })).toBeInTheDocument();
    expect(await screen.findByText("eticmembers.members.read")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Ada Lovelace" })).toHaveAttribute(
      "href",
      "/members/m1",
    );
  });

  it("retire une permission", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Retirer eticmembers.members.read" }));
    await waitFor(() =>
      expect(groupsApi.removePermission).toHaveBeenCalledWith("g1", "eticmembers.members.read"),
    );
  });

  it("supprime en deux temps quand le groupe a encore des membres", async () => {
    const user = userEvent.setup();
    vi.mocked(groupsApi.remove)
      .mockRejectedValueOnce(
        new ErreurApi(409, "conflict", "Groupe non vide", { confirm_required: true, member_count: 3 }),
      )
      .mockResolvedValueOnce({} as never);
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Plus d'actions" }));
    await user.click(await screen.findByRole("menuitem", { name: /Supprimer ce groupe/ }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le groupe" });
    await user.click(within(dialogue).getByRole("button", { name: "Confirmer" }));
    expect(
      await within(dialogue).findByText(/3 membres sont encore rattachés au groupe « Bureau »/),
    ).toBeInTheDocument();
    expect(groupsApi.remove).toHaveBeenLastCalledWith("g1", false);

    await user.click(within(dialogue).getByRole("button", { name: "Supprimer quand même" }));
    expect(await screen.findByText("Liste des groupes")).toBeInTheDocument();
    expect(groupsApi.remove).toHaveBeenLastCalledWith("g1", true);
  });

  it("verrouille la modification d'un groupe critique hors superadmin", async () => {
    superadmin = false;
    renderPage({ ...GROUPE, is_system: true });
    const modifier = await screen.findByRole("button", { name: "Modifier" });
    expect(modifier).toHaveAccessibleDescription(/Groupe critique : modification bloquée/);
  });

  it("pendant le chargement, montre la forme de la fiche : une seule annonce, sans retour", () => {
    vi.mocked(groupsApi.list).mockReturnValue(new Promise(() => {}) as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/groups/g1"]}>
          <Routes>
            <Route path="/groups/:id" element={<GroupDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("Chargement…");
    expect(screen.queryByText("Retour à la liste")).not.toBeInTheDocument();
    // Les deux cartes, avec leurs vrais titres, muettes et hors de portée du clavier.
    const zone = document.querySelector("[aria-hidden][inert]") as HTMLElement;
    const titres = zone.querySelectorAll('[data-slot="card-title"]');
    expect(Array.from(titres, (titre) => titre.textContent)).toEqual([
      "Permissions du groupe",
      "Membres du groupe",
    ]);
    // La vraie table des membres en chargement, en-têtes compris.
    const table = zone.querySelector('[data-slot="data-table"]') as HTMLElement;
    expect(table).toHaveTextContent(/Nom.*E-mail.*Statut/);
    expect(table.querySelector('[data-slot="data-table-skeleton"]')).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("dit qu'un groupe absent de la liste est introuvable, avec le retour à la liste", async () => {
    vi.mocked(groupsApi.list).mockResolvedValue({ items: [GROUPE] } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/groups/inconnu"]}>
          <Routes>
            <Route path="/groups/:id" element={<GroupDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Groupe introuvable.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Retour à la liste" })).toHaveAttribute("href", "/groups");
  });

  it("n'annonce pas une panne comme un groupe introuvable, et propose de réessayer", async () => {
    vi.mocked(groupsApi.list).mockRejectedValueOnce(
      new ErreurApi(500, "internal_error", "Erreur serveur", null),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/groups/g1"]}>
          <Routes>
            <Route path="/groups/:id" element={<GroupDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Erreur serveur")).toBeInTheDocument();
    expect(screen.queryByText("Groupe introuvable.")).not.toBeInTheDocument();
    vi.mocked(groupsApi.list).mockResolvedValue({ items: [GROUPE] } as never);
    await userEvent.setup().click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Bureau" })).toBeInTheDocument();
  });
});
