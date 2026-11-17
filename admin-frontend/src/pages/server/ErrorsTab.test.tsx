import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ErrorsTab } from "./ErrorsTab";
import { systemApi } from "../../api/system";
import { ErreurApi } from "@etic-insa/auth";
import type { ServerEvent } from "../../types/api";

vi.mock("../../api/system", () => ({
  systemApi: { listEvents: vi.fn(), resolveEvent: vi.fn(), bulkResolveEvents: vi.fn() },
}));

const OPEN: ServerEvent = {
  id: "11111111-1111-1111-1111-111111111111",
  level: "critical",
  source: "backup",
  message: "Le dump de la base a échoué",
  detail: "Traceback (most recent call last): …",
  context: { database: "etic" },
  http_method: null,
  path: null,
  status_code: null,
  resolved: false,
  resolved_at: null,
  resolved_by_member_id: null,
  resolved_by_label: null,
  created_at: "2026-10-30T09:15:00Z",
};
const RESOLVED: ServerEvent = {
  ...OPEN,
  id: "22222222-2222-2222-2222-222222222222",
  level: "warning",
  source: "exception",
  message: "Requête lente",
  detail: null,
  context: null,
  http_method: "GET",
  path: "/api/v1/members",
  status_code: 504,
  resolved: true,
  resolved_at: "2026-10-30T10:00:00Z",
  resolved_by_label: "Ada Lovelace",
  created_at: "2026-10-30T08:00:00Z",
};

function UrlProbe() {
  return <output data-testid="url">{useLocation().search}</output>;
}

function renderTab(url = "/server?tab=errors") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={[url]}>
      <ErrorsTab />
      <UrlProbe />
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

const lastParams = () => vi.mocked(systemApi.listEvents).mock.lastCall?.[0];

beforeEach(() => {
  vi.mocked(systemApi.listEvents)
    .mockReset()
    .mockResolvedValue({ items: [OPEN, RESOLVED], total: 2, limit: 50, offset: 0 });
  vi.mocked(systemApi.resolveEvent).mockReset().mockResolvedValue({ ...OPEN, resolved: true });
  vi.mocked(systemApi.bulkResolveEvents).mockReset().mockResolvedValue({ updated: 2 } as never);
});

afterEach(() => cleanup());

describe("ErrorsTab", () => {
  it("charge en quelques lignes fantômes, pas une page entière", () => {
    vi.mocked(systemApi.listEvents).mockReturnValue(new Promise(() => {}));
    renderTab();
    expect(screen.getAllByText("Chargement…")).toHaveLength(1);
    const fantomes = document.querySelectorAll("[data-slot=data-table-skeleton]").length;
    expect(fantomes).toBeGreaterThan(0);
    // Moins que la taille de la page (50) : d'ordinaire, peu d'erreurs sont ouvertes.
    expect(fantomes).toBeLessThan(50);
  });

  it("liste les erreurs non résolues par défaut", async () => {
    renderTab();
    const table = await screen.findByRole("table", { name: "Erreurs du serveur" });
    const ligne = (await within(table).findByText("Le dump de la base a échoué")).closest(
      "tr",
    ) as HTMLElement;
    expect(ligne).toHaveTextContent("Critique");
    expect(ligne).toHaveTextContent("backup");
    expect(ligne).toHaveTextContent("Ouverte");
    const resolue = within(table).getByText("Requête lente").closest("tr") as HTMLElement;
    expect(resolue).toHaveTextContent("Résolue · Ada Lovelace");
    expect(lastParams()).toMatchObject({ resolved: false, limit: 50, offset: 0 });
  });

  it("filtre par source et par statut", async () => {
    const user = userEvent.setup();
    renderTab();
    await screen.findByText("Requête lente");
    await user.type(screen.getByRole("searchbox", { name: "Filtrer par source" }), "backup");
    // Recopiée dans l'URL après la pause de frappe (nulle en test : `setSearchDelay(0)`).
    await waitFor(() => expect(lastParams()).toMatchObject({ source: "backup" }));

    await user.click(screen.getByRole("combobox", { name: "Filtrer par statut" }));
    await user.click(await screen.findByRole("option", { name: "Toutes" }));
    await waitFor(() => expect(lastParams()).toMatchObject({ resolved: undefined }));
  });

  it("relit filtres et page depuis l'URL, garde l'onglet et revient en page 1 au changement", async () => {
    const user = userEvent.setup();
    renderTab("/server?tab=errors&niveau=critical&statut=toutes&recherche=backup&offset=50");
    await screen.findByText("Requête lente");
    expect(lastParams()).toMatchObject({
      level: "critical",
      source: "backup",
      resolved: undefined,
      offset: 50,
    });
    expect(screen.getByRole("searchbox", { name: "Filtrer par source" })).toHaveValue("backup");

    await user.click(screen.getByRole("combobox", { name: "Filtrer par niveau" }));
    await user.click(await screen.findByRole("option", { name: "Avertissement" }));
    await waitFor(() =>
      expect(lastParams()).toMatchObject({ level: "warning", source: "backup", offset: 0 }),
    );
    const url = new URLSearchParams(screen.getByTestId("url").textContent ?? "");
    expect(url.get("tab")).toBe("errors");
    expect(url.get("niveau")).toBe("warning");
    expect(url.get("statut")).toBe("toutes");
    expect(url.has("offset")).toBe(false);

    // Réinitialiser retire les filtres, pas l'onglet.
    await user.click(screen.getByRole("button", { name: /Réinitialiser/ }));
    await waitFor(() => expect(screen.getByTestId("url")).toHaveTextContent("?tab=errors"));
    expect(screen.getByTestId("url").textContent).toBe("?tab=errors");
  });

  it("déplie le détail d'une erreur", async () => {
    const user = userEvent.setup();
    renderTab();
    const [premier] = await screen.findAllByRole("button", { name: /^Détail de l'erreur du/ });
    await user.click(premier);
    expect(premier).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("Traceback (most recent call last): …")).toBeInTheDocument();
    expect(screen.getByText(OPEN.id)).toBeInTheDocument();
  });

  it("résout et rouvre une erreur", async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole("button", { name: "Résoudre" }));
    await waitFor(() => expect(systemApi.resolveEvent).toHaveBeenCalledWith(OPEN.id, true));
    await user.click(screen.getByRole("button", { name: "Rouvrir" }));
    await waitFor(() => expect(systemApi.resolveEvent).toHaveBeenCalledWith(RESOLVED.id, false));
  });

  it("résout la sélection en une fois", async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("checkbox", { name: "Sélectionner toutes les erreurs de la page" }),
    );
    expect(screen.getByText("2 erreurs sélectionnées")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Résoudre la sélection" }));
    await waitFor(() =>
      expect(systemApi.bulkResolveEvents).toHaveBeenCalledWith([OPEN.id, RESOLVED.id], true),
    );
  });

  it("affiche l'échec d'une résolution", async () => {
    const user = userEvent.setup();
    vi.mocked(systemApi.resolveEvent).mockRejectedValue(
      new ErreurApi(403, "FORBIDDEN", "Permission refusée", null),
    );
    renderTab();
    await user.click(await screen.findByRole("button", { name: "Résoudre" }));
    expect(await screen.findByText("Permission refusée")).toBeInTheDocument();
  });

  it("affiche l'erreur de chargement sans état vide", async () => {
    vi.mocked(systemApi.listEvents).mockRejectedValue(
      new ErreurApi(500, "INTERNAL", "Journal indisponible", null),
    );
    renderTab();
    expect(await screen.findByText("Journal indisponible")).toBeInTheDocument();
    expect(screen.queryByText("Aucune erreur pour ces critères.")).not.toBeInTheDocument();
  });
});
