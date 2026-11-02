import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupsListPage } from "./GroupsListPage";
import { groupsApi } from "../../api/groups";
import { ErreurApi } from "@etic-insa/auth";
import type { Group } from "../../types/api";

let superadmin = true;
let allowed = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: () => allowed,
    isSuperadmin: superadmin,
    me: { member_id: "x" },
  }),
}));
vi.mock("../../api/groups", () => ({
  groupsApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));

const groupe = (overrides: Partial<Group>): Group => ({
  id: "g1",
  code: "bureau",
  name: "Bureau",
  description: "Le bureau de l'association",
  is_system: false,
  is_core: false,
  created_at: "2026-09-01T10:00:00Z",
  updated_at: "2026-09-01T10:00:00Z",
  ...overrides,
});

const BUREAU = groupe({});
const SUPERADMINS = groupe({
  id: "g2",
  code: "superadmin",
  name: "Superadministrateurs",
  description: null,
  is_system: true,
  is_core: true,
});

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={["/groups"]}>
      <Routes>
        <Route path="/groups" element={<GroupsListPage />} />
        <Route path="/groups/:id" element={<p>Fiche du groupe</p>} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

beforeEach(() => {
  superadmin = true;
  allowed = true;
  vi.mocked(groupsApi.list)
    .mockReset()
    .mockResolvedValue({ items: [BUREAU, SUPERADMINS] } as never);
  vi.mocked(groupsApi.remove).mockReset();
  vi.mocked(groupsApi.update).mockReset().mockResolvedValue({} as never);
});

afterEach(() => cleanup());

describe("GroupsListPage", () => {
  it("liste les groupes, avec un lien vers chaque fiche et leurs marqueurs", async () => {
    renderPage();
    expect(await screen.findByRole("link", { name: "Bureau" })).toHaveAttribute(
      "href",
      "/groups/g1",
    );
    const ligne = screen.getByRole("link", { name: "Superadministrateurs" }).closest("tr")!;
    expect(within(ligne).getByRole("img", { name: /Élément critique/ })).toBeInTheDocument();
    expect(within(ligne).getByRole("img", { name: /indispensable/ })).toBeInTheDocument();
    expect(within(ligne).getByText("—")).toBeInTheDocument();
  });

  it("ouvre la fiche au clic sur la ligne", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByText("Le bureau de l'association"));
    expect(await screen.findByText("Fiche du groupe")).toBeInTheDocument();
  });

  it("verrouille la suppression et le tag d'un groupe indispensable", async () => {
    renderPage();
    const ligne = (await screen.findByRole("link", { name: "Superadministrateurs" })).closest(
      "tr",
    )!;
    expect(within(ligne).getByRole("button", { name: "Supprimer ce groupe" })).toHaveAccessibleDescription(
      /suppression impossible/,
    );
    expect(
      within(ligne).getByRole("button", { name: "Groupe critique : Superadministrateurs" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("bascule le tag critique (superadmin seulement)", async () => {
    const user = userEvent.setup();
    renderPage();
    const bascule = await screen.findByRole("button", { name: "Groupe critique : Bureau" });
    expect(bascule).toHaveAttribute("aria-pressed", "false");
    await user.click(bascule);
    await waitFor(() => expect(groupsApi.update).toHaveBeenCalledWith("g1", { is_system: true }));
  });

  it("n'offre pas le tag critique hors superadmin", async () => {
    superadmin = false;
    renderPage();
    await screen.findByRole("link", { name: "Bureau" });
    expect(screen.queryByRole("button", { name: /Groupe critique/ })).not.toBeInTheDocument();
  });

  it("supprime en deux temps quand le groupe a encore des membres", async () => {
    const user = userEvent.setup();
    vi.mocked(groupsApi.remove)
      .mockRejectedValueOnce(
        new ErreurApi(409, "conflict", "Groupe non vide", { confirm_required: true, member_count: 2 }),
      )
      .mockResolvedValueOnce({} as never);
    renderPage();
    const ligne = (await screen.findByRole("link", { name: "Bureau" })).closest("tr")!;
    await user.click(within(ligne).getByRole("button", { name: "Supprimer ce groupe" }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le groupe" });
    expect(within(dialogue).getByText(/Supprimer le groupe « Bureau » \?/)).toBeInTheDocument();
    await user.click(within(dialogue).getByRole("button", { name: "Confirmer" }));
    expect(
      await within(dialogue).findByText(/2 membres sont encore rattachés au groupe « Bureau »/),
    ).toBeInTheDocument();
    expect(groupsApi.remove).toHaveBeenLastCalledWith("g1", false);

    await user.click(within(dialogue).getByRole("button", { name: "Supprimer quand même" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(groupsApi.remove).toHaveBeenLastCalledWith("g1", true);
  });

  it("oublie l'escalade à la fermeture : rouvert, le dialogue redemande d'abord", async () => {
    const user = userEvent.setup();
    vi.mocked(groupsApi.remove).mockRejectedValue(
      new ErreurApi(409, "conflict", "Groupe non vide", { confirm_required: true, member_count: 2 }),
    );
    renderPage();
    const ligne = (await screen.findByRole("link", { name: "Bureau" })).closest("tr")!;
    await user.click(within(ligne).getByRole("button", { name: "Supprimer ce groupe" }));
    let dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le groupe" });
    await user.click(within(dialogue).getByRole("button", { name: "Confirmer" }));
    await within(dialogue).findByRole("button", { name: "Supprimer quand même" });

    await user.click(within(dialogue).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    await user.click(within(ligne).getByRole("button", { name: "Supprimer ce groupe" }));
    dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le groupe" });
    expect(within(dialogue).getByText(/Supprimer le groupe « Bureau » \?/)).toBeInTheDocument();
    expect(within(dialogue).getByRole("button", { name: "Confirmer" })).toBeInTheDocument();
  });

  it("affiche l'erreur de chargement", async () => {
    vi.mocked(groupsApi.list).mockReset().mockRejectedValue(new Error("Panne réseau"));
    renderPage();
    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("refuse la page sans la permission de gérer les accès", () => {
    allowed = false;
    renderPage();
    expect(screen.getByText(/Vous n'avez pas la permission nécessaire/)).toBeInTheDocument();
    expect(groupsApi.list).not.toHaveBeenCalled();
  });
});
