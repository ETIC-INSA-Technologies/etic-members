import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import { LogsPage } from "./LogsPage";
import { logsApi } from "../../api/logs";
import { ErreurApi } from "@etic-insa/auth";
import type { LogEntry } from "../../types/api";

let canManageSystem = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => canManageSystem }),
}));
vi.mock("../../api/logs", () => ({
  logsApi: { list: vi.fn(), facets: vi.fn() },
}));

const CREATED: LogEntry = {
  id: "11111111-1111-1111-1111-111111111111",
  created_at: "2026-10-30T09:15:00Z",
  actor_member_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  actor_label: "Ada Lovelace",
  action: "group.created",
  resource_type: "group",
  resource_id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  resource_label: "Bureau",
  old_value: null,
  new_value: { code: "bureau" },
  application_id: null,
  ip_address: null,
  user_agent: "Mozilla/5.0 (test)",
};
const SYSTEM: LogEntry = {
  ...CREATED,
  id: "22222222-2222-2222-2222-222222222222",
  actor_member_id: null,
  actor_label: null,
  action: "member.updated",
  resource_type: "member",
  resource_id: null,
  resource_label: null,
  old_value: { status: "active" },
  new_value: { status: "alumni" },
  user_agent: null,
};

function UrlProbe() {
  return <output data-testid="url">{useLocation().search}</output>;
}

function renderPage(url = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={[url]}>
      <LogsPage />
      <UrlProbe />
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

const lastListParams = () => vi.mocked(logsApi.list).mock.lastCall?.[0];

beforeEach(() => {
  canManageSystem = true;
  vi.mocked(logsApi.list)
    .mockReset()
    .mockResolvedValue({ items: [CREATED, SYSTEM], total: 2, limit: 50, offset: 0 });
  vi.mocked(logsApi.facets)
    .mockReset()
    .mockResolvedValue({ actions: ["group.created", "member.updated"], resource_types: ["group", "member"] });
});

afterEach(() => cleanup());

describe("LogsPage", () => {
  it("liste les événements avec acteur, action lisible et ressource", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Journal des événements" });
    const first = (await within(table).findByText("Ada Lovelace")).closest("tr") as HTMLElement;
    expect(first).toHaveTextContent("Groupe créé");
    expect(first).toHaveTextContent("group.created");
    expect(first).toHaveTextContent("Bureau");
    // Sans acteur ni libellé de ressource : un tiret, et le type de ressource.
    const second = within(table).getByText("member.updated").closest("tr") as HTMLElement;
    expect(second).toHaveTextContent("—");
    expect(second).toHaveTextContent("member");
    expect(lastListParams()).toEqual({ action: undefined, resource_type: undefined, limit: 50, offset: 0 });
  });

  it("déplie le détail d'un événement, un seul à la fois", async () => {
    const user = userEvent.setup();
    renderPage();
    const [firstToggle, secondToggle] = await screen.findAllByRole("button", {
      name: /^Détail de l'événement du/,
    });
    expect(firstToggle).toHaveAttribute("aria-expanded", "false");

    await user.click(firstToggle);
    expect(firstToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Nouvelle valeur")).toBeInTheDocument();
    expect(screen.getByText(/"code": "bureau"/)).toBeInTheDocument();
    expect(screen.getByText("Mozilla/5.0 (test)")).toBeInTheDocument();
    expect(screen.getByText(CREATED.resource_id as string)).toBeInTheDocument();

    await user.click(secondToggle);
    expect(secondToggle).toHaveAttribute("aria-expanded", "true");
    expect(firstToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(/"status": "alumni"/)).toBeInTheDocument();
    expect(screen.queryByText(/"code": "bureau"/)).not.toBeInTheDocument();
  });

  it("filtre par action et par type de ressource, depuis la première page", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Ada Lovelace");

    await user.click(screen.getByRole("combobox", { name: "Filtrer par action" }));
    await user.keyboard("créé");
    await user.click(await screen.findByRole("option", { name: /Groupe créé/ }));
    await waitFor(() => expect(lastListParams()).toMatchObject({ action: "group.created", offset: 0 }));

    await user.click(screen.getByRole("combobox", { name: "Filtrer par type de ressource" }));
    await user.click(await screen.findByRole("option", { name: "member" }));
    await waitFor(() =>
      expect(lastListParams()).toMatchObject({ action: "group.created", resource_type: "member" }),
    );

    await user.click(screen.getByRole("button", { name: /Réinitialiser/ }));
    await waitFor(() =>
      expect(lastListParams()).toMatchObject({ action: undefined, resource_type: undefined }),
    );
  });

  it("relit filtres et page depuis l'URL, et revient en page 1 au changement de filtre", async () => {
    const user = userEvent.setup();
    renderPage("/?action=group.created&offset=50");
    await screen.findByText("Ada Lovelace");
    expect(lastListParams()).toEqual({
      action: "group.created",
      resource_type: undefined,
      limit: 50,
      offset: 50,
    });

    await user.click(screen.getByRole("combobox", { name: "Filtrer par type de ressource" }));
    await user.click(await screen.findByRole("option", { name: "member" }));
    await waitFor(() =>
      expect(lastListParams()).toMatchObject({
        action: "group.created",
        resource_type: "member",
        offset: 0,
      }),
    );
    const url = new URLSearchParams(screen.getByTestId("url").textContent ?? "");
    expect(url.get("action")).toBe("group.created");
    expect(url.get("ressource")).toBe("member");
    expect(url.has("offset")).toBe(false);
  });

  it("dit qu'aucun événement ne correspond", async () => {
    vi.mocked(logsApi.list).mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 });
    renderPage();
    expect(await screen.findByText("Aucun événement pour ces critères.")).toBeInTheDocument();
  });

  it("affiche l'échec du chargement", async () => {
    vi.mocked(logsApi.list).mockRejectedValue(new ErreurApi(500, "internal", "Erreur serveur", null));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Erreur serveur");
  });

  it("refuse la page sans la permission système", () => {
    canManageSystem = false;
    renderPage();
    expect(screen.getByText(/eticmembers\.system\.manage/)).toBeInTheDocument();
    expect(logsApi.list).not.toHaveBeenCalled();
  });
});
