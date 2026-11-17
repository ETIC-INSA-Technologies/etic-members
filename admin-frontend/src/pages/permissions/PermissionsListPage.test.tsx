import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PermissionsListPage } from "./PermissionsListPage";
import { permissionsApi } from "../../api/permissions";
import { ErreurApi } from "@etic-insa/auth";
import type { Permission } from "../../types/api";

let superadmin = true;
let allowed = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: () => allowed,
    isSuperadmin: superadmin,
    me: { member_id: "x" },
  }),
}));
vi.mock("../../api/permissions", () => ({
  permissionsApi: {
    list: vi.fn(),
    prefixes: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  },
}));
vi.mock("../../api/applications", () => ({
  applicationsApi: {
    list: vi.fn().mockResolvedValue({ items: [{ code: "eticdocs", name: "ETIC Docs" }] }),
  },
}));

const permission = (overrides: Partial<Permission>): Permission => ({
  id: "p1",
  code: "eticmembers.members.read",
  name: "Lire les membres",
  description: "Consulter l'annuaire",
  scope: null,
  is_system: false,
  is_core: false,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
  ...overrides,
});

const LECTURE = permission({});
const CRITIQUE = permission({
  id: "p2",
  code: "eticmembers.critical.manage",
  name: "Gérer le critique",
  description: null,
  is_system: true,
});

function UrlProbe() {
  return <output data-testid="url">{useLocation().search}</output>;
}

function renderPage(url = "/") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={[url]}>
      <PermissionsListPage />
      <UrlProbe />
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

beforeEach(() => {
  superadmin = true;
  allowed = true;
  vi.mocked(permissionsApi.list)
    .mockReset()
    .mockResolvedValue({ items: [LECTURE, CRITIQUE], total: 2, limit: 25, offset: 0 });
  vi.mocked(permissionsApi.prefixes)
    .mockReset()
    .mockResolvedValue({ items: ["eticmembers", "eticdocs"] });
  vi.mocked(permissionsApi.create).mockReset().mockResolvedValue(LECTURE);
  vi.mocked(permissionsApi.update).mockReset().mockResolvedValue(LECTURE);
  vi.mocked(permissionsApi.remove).mockReset();
});

afterEach(() => cleanup());

describe("PermissionsListPage", () => {
  it("liste les permissions avec leurs marqueurs", async () => {
    renderPage();
    expect(await screen.findByText("Lire les membres")).toBeInTheDocument();
    const ligne = screen.getByText("eticmembers.critical.manage").closest("tr")!;
    expect(within(ligne).getByRole("img", { name: /Élément critique/ })).toBeInTheDocument();
    expect(within(ligne).getByRole("button", { name: "Supprimer cette permission" })).toHaveAccessibleDescription(
      /Permission critique : suppression bloquée/,
    );
  });

  it("filtre par application, nommée d'après l'application", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Lire les membres");
    await user.click(screen.getByRole("combobox", { name: "Filtrer par application" }));
    await user.click(await screen.findByRole("option", { name: "ETIC Docs" }));
    await waitFor(() =>
      expect(permissionsApi.list).toHaveBeenLastCalledWith(
        { limit: 25, offset: 0, app: "eticdocs" },
        expect.anything(),
      ),
    );
  });

  it("relit application, taille et page depuis l'URL, et revient en page 1 au changement de filtre", async () => {
    const user = userEvent.setup();
    vi.mocked(permissionsApi.list).mockResolvedValue({
      items: [LECTURE, CRITIQUE],
      total: 60,
      limit: 10,
      offset: 10,
    });
    renderPage("/?app=eticmembers&offset=10&limit=10");
    await screen.findByText("Lire les membres");
    expect(permissionsApi.list).toHaveBeenLastCalledWith(
      { limit: 10, offset: 10, app: "eticmembers" },
      expect.anything(),
    );

    await user.click(screen.getByRole("combobox", { name: "Filtrer par application" }));
    await user.click(await screen.findByRole("option", { name: "ETIC Docs" }));
    await waitFor(() =>
      expect(permissionsApi.list).toHaveBeenLastCalledWith(
        { limit: 10, offset: 0, app: "eticdocs" },
        expect.anything(),
      ),
    );
    const url = new URLSearchParams(screen.getByTestId("url").textContent ?? "");
    expect(url.get("app")).toBe("eticdocs");
    expect(url.get("limit")).toBe("10");
    expect(url.has("offset")).toBe(false);
  });

  it("ramène à la dernière page un lien vers une page qui n'existe plus", async () => {
    // Le lien vise le rang 200 ; il ne reste que 30 permissions, 25 par page.
    vi.mocked(permissionsApi.list).mockImplementation(async (params) =>
      params?.offset === 200
        ? { items: [], total: 30, limit: 25, offset: 200 }
        : { items: [LECTURE, CRITIQUE], total: 30, limit: 25, offset: params?.offset ?? 0 },
    );
    renderPage("/?offset=200");
    await waitFor(() =>
      expect(permissionsApi.list).toHaveBeenLastCalledWith(
        { limit: 25, offset: 25, app: undefined },
        expect.anything(),
      ),
    );
    expect(await screen.findByText("Lire les membres")).toBeInTheDocument();
    expect(new URLSearchParams(screen.getByTestId("url").textContent ?? "").get("offset")).toBe("25");
  });

  it("crée une permission, le code mis en minuscules", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Créer une permission" }));
    const dialogue = await screen.findByRole("dialog", { name: "Créer une permission" });
    const code = within(dialogue).getByRole("textbox", { name: /^Code/ });
    await waitFor(() => expect(code).toHaveFocus());
    await user.click(code);
    await user.paste("EticMembers.Foo.Bar");
    await user.type(within(dialogue).getByRole("textbox", { name: /^Nom affiché/ }), "Foo");
    await user.click(within(dialogue).getByRole("button", { name: "Enregistrer" }));

    // TanStack Query passe aussi son contexte de mutation en second argument.
    await waitFor(() =>
      expect(vi.mocked(permissionsApi.create).mock.calls[0]?.[0]).toEqual({
        code: "eticmembers.foo.bar",
        name: "Foo",
        description: "",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("modifie une permission depuis son code, sans toucher au code", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "eticmembers.members.read" }));
    const dialogue = await screen.findByRole("dialog", { name: "Modifier la permission" });
    expect(within(dialogue).getByRole("textbox", { name: /^Code/ })).toBeDisabled();
    const nom = within(dialogue).getByRole("textbox", { name: /^Nom affiché/ });
    await user.clear(nom);
    await user.type(nom, "Lire l'annuaire");
    await user.click(within(dialogue).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() =>
      expect(permissionsApi.update).toHaveBeenCalledWith("p1", {
        name: "Lire l'annuaire",
        description: "Consulter l'annuaire",
      }),
    );
  });

  it("garde une permission critique hors de portée d'un non-superadmin", async () => {
    superadmin = false;
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByText("eticmembers.critical.manage"));
    expect(
      screen.queryByRole("button", { name: "eticmembers.critical.manage" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Permission critique/ })).not.toBeInTheDocument();
  });

  it("bascule le tag critique", async () => {
    const user = userEvent.setup();
    renderPage();
    const bascule = await screen.findByRole("button", {
      name: "Permission critique : eticmembers.critical.manage",
    });
    expect(bascule).toHaveAttribute("aria-pressed", "true");
    await user.click(bascule);
    await waitFor(() =>
      expect(permissionsApi.update).toHaveBeenCalledWith("p2", { is_system: false }),
    );
  });

  it("supprime en deux temps quand la permission est encore utilisée", async () => {
    const user = userEvent.setup();
    vi.mocked(permissionsApi.remove)
      .mockRejectedValueOnce(
        new ErreurApi(409, "conflict", "Permission utilisée", {
          confirm_required: true,
          group_usage: 2,
          application_usage: 1,
        }),
      )
      .mockResolvedValueOnce({} as never);
    renderPage();
    const ligne = (await screen.findByText("Lire les membres")).closest("tr")!;
    await user.click(within(ligne).getByRole("button", { name: "Supprimer cette permission" }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer la permission" });
    await user.click(within(dialogue).getByRole("button", { name: "Confirmer" }));
    expect(
      await within(dialogue).findByText(/2 groupes utilisent et 1 application utilise encore/),
    ).toBeInTheDocument();
    expect(permissionsApi.remove).toHaveBeenLastCalledWith("p1", false);

    await user.click(within(dialogue).getByRole("button", { name: "Supprimer quand même" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(permissionsApi.remove).toHaveBeenLastCalledWith("p1", true);
  });

  it("affiche l'erreur de chargement", async () => {
    vi.mocked(permissionsApi.list).mockReset().mockRejectedValue(new Error("Panne réseau"));
    renderPage();
    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("refuse la page sans la permission de gérer les accès", () => {
    allowed = false;
    renderPage();
    expect(screen.getByText(/Vous n'avez pas la permission nécessaire/)).toBeInTheDocument();
    expect(permissionsApi.list).not.toHaveBeenCalled();
  });
});
