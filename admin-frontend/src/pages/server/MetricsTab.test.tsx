import type { ReactNode } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsTab } from "./MetricsTab";
import { systemApi } from "../../api/system";
import { ErreurApi } from "@etic-insa/auth";
import type { SystemMetrics } from "../../types/api";

vi.mock("../../api/system", () => ({
  systemApi: { metrics: vi.fn() },
}));

const GO = 1024 ** 3;

const METRICS: SystemMetrics = {
  generated_at: "2026-10-30T09:15:00Z",
  app: { environment: "production", python_version: "3.13.1", uptime_seconds: 3 * 86400 + 3600 },
  system: {
    cpu_count: 4,
    load_1m: 3.8,
    load_5m: 1,
    load_15m: 0.5,
    memory: { total_bytes: 8 * GO, available_bytes: 6 * GO },
    disk: { total_bytes: 100 * GO, used_bytes: 95 * GO, free_bytes: 5 * GO },
  },
  database: {
    engine: "PostgreSQL 17",
    reachable: true,
    latency_ms: 2,
    size_bytes: 50 * 1024 ** 2,
    active_connections: 0,
  },
  incidents: { open_critical: 1, open_error: 2, open_warning: 0, last_24h: 5 },
  backups: {
    storage_configured: true,
    storage_reachable: true,
    last_db_backup_at: "2026-10-30T03:00:00Z",
    db_backup_overdue: true,
    last_media_backup_at: "2026-10-30T03:00:00Z",
    media_backup_overdue: false,
  },
};

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    );
  }
  render(<MetricsTab />, { wrapper: Wrapper });
}

beforeEach(() => {
  vi.mocked(systemApi.metrics).mockReset().mockResolvedValue(METRICS);
});

afterEach(() => cleanup());

describe("MetricsTab", () => {
  it("résume l'état du serveur en tuiles", async () => {
    renderTab();
    expect(await screen.findByText("Opérationnelle")).toBeInTheDocument();
    expect(screen.getByText("Latence 2 ms")).toBeInTheDocument();
    // Trois erreurs ouvertes, dont une critique.
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("dont 1 critique")).toBeInTheDocument();
    // Une sauvegarde en retard l'emporte sur le reste.
    expect(screen.getByText("En retard")).toBeInTheDocument();
    expect(screen.getByText(/Environnement production · Python 3\.13\.1/)).toBeInTheDocument();
  });

  it("mène des trois premières tuiles à leur onglet", async () => {
    renderTab();
    await screen.findByText("Opérationnelle");
    expect(screen.getByRole("link", { name: /Base de données/ })).toHaveAttribute(
      "href",
      "/server?tab=storage",
    );
    expect(screen.getByRole("link", { name: /Erreurs ouvertes/ })).toHaveAttribute(
      "href",
      "/server?tab=errors",
    );
    // La tuile et le point d'attention « Sauvegardes en retard » mènent au même onglet.
    const liens = screen.getAllByRole("link", { name: /Sauvegardes/ });
    expect(liens).toHaveLength(2);
    for (const lien of liens) expect(lien).toHaveAttribute("href", "/server?tab=backups");
  });

  it("dit qu'aucune sauvegarde n'existe sans bucket configuré", async () => {
    vi.mocked(systemApi.metrics).mockResolvedValue({
      ...METRICS,
      backups: { ...METRICS.backups, storage_configured: false },
    });
    renderTab();
    expect(await screen.findByText("Aucune")).toBeInTheDocument();
    expect(screen.getByText("Bucket S3 non configuré")).toBeInTheDocument();
  });

  it("nomme chaque point d'attention, le plus grave en premier", async () => {
    renderTab();
    expect(await screen.findByText("4 points d'attention")).toBeInTheDocument();
    const points = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(points).toEqual([
      "3 erreurs ouvertes, dont 1 critique",
      "Sauvegardes en retard",
      "Processeur à 95 %",
      "Disque à 95 %",
    ]);
    expect(screen.getByRole("link", { name: "3 erreurs ouvertes, dont 1 critique" })).toHaveAttribute(
      "href",
      "/server?tab=errors",
    );
    // La mémoire, à 25 %, n'est pas un point d'attention.
    expect(points.join(" ")).not.toMatch(/Mémoire/);
  });

  it("dit que tout fonctionne quand rien n'appelle l'attention", async () => {
    vi.mocked(systemApi.metrics).mockResolvedValue({
      ...METRICS,
      system: {
        ...METRICS.system,
        load_1m: 0.4,
        disk: { total_bytes: 100 * GO, used_bytes: 40 * GO, free_bytes: 60 * GO },
      },
      incidents: { open_critical: 0, open_error: 0, open_warning: 0, last_24h: 0 },
      backups: { ...METRICS.backups, db_backup_overdue: false },
    });
    renderTab();
    expect(await screen.findByText("Tout fonctionne normalement")).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("montre processeur, mémoire et disque en jauges colorées, avec leur état", async () => {
    renderTab();
    const cpu = await screen.findByRole("progressbar", { name: "Processeur" });
    expect(cpu).toHaveAttribute("aria-valuenow", "95");
    expect(within(screen.getByRole("group", { name: "Processeur" })).getByText("Critique")).toBeInTheDocument();
    const memoire = screen.getByRole("progressbar", { name: "Mémoire (RAM)" });
    expect(memoire).toHaveAttribute("aria-valuenow", "25");
    const carteMemoire = screen.getByRole("group", { name: "Mémoire (RAM)" });
    expect(within(carteMemoire).getByText("Normale")).toBeInTheDocument();
    expect(within(carteMemoire).getByText("25 %")).toBeInTheDocument();
    // La jauge ne contient que sa piste : le « ? » focalisable reste dehors.
    expect(within(cpu).queryByRole("img")).not.toBeInTheDocument();
    const disque = screen.getByRole("progressbar", { name: "Disque" });
    expect(disque).toHaveAttribute("aria-valuenow", "95");
    expect(screen.getByText(/95 Go sur 100 Go · 5 Go libres/)).toBeInTheDocument();
  });

  it("rapporte la charge CPU au nombre de cœurs", async () => {
    renderTab();
    expect(await screen.findByText(/4 cœurs · moyenne 5 min 25 %, 15 min 13 %/)).toBeInTheDocument();
  });

  it("garde la charge brute sans nombre de cœurs, et dit quand elle manque", async () => {
    vi.mocked(systemApi.metrics).mockResolvedValueOnce({
      ...METRICS,
      system: { ...METRICS.system, cpu_count: null },
    });
    renderTab();
    expect(await screen.findByText(/Charge brute 1 \/ 5 \/ 15 min : 3\.80 \/ 1\.00 \/ 0\.50/)).toBeInTheDocument();
    cleanup();
    vi.mocked(systemApi.metrics).mockResolvedValueOnce({
      ...METRICS,
      system: { ...METRICS.system, load_1m: null, load_5m: null, load_15m: null },
    });
    renderTab();
    expect(await screen.findByText("Charge indisponible sur ce système")).toBeInTheDocument();
  });

  it("explique moteur, taille et connexions actives par une bulle", async () => {
    vi.mocked(systemApi.metrics).mockResolvedValue({
      ...METRICS,
      database: { ...METRICS.database, engine: "postgresql" },
    });
    renderTab();
    const valeur = (libelle: string) =>
      screen.getByText(libelle).closest("dt")?.nextElementSibling;
    expect(await screen.findByText("Moteur")).toBeInTheDocument();
    // Le nom technique du dialecte devient un nom lisible.
    expect(valeur("Moteur")).toHaveTextContent("PostgreSQL");
    // Zéro connexion est une valeur, pas une absence.
    expect(valeur("Connexions actives")).toHaveTextContent("0");
    for (const libelle of ["Moteur", "Taille", "Connexions actives"]) {
      const dt = screen.getByText(libelle).closest("dt") as HTMLElement;
      expect(within(dt).getByRole("img").getAttribute("aria-label")).toBeTruthy();
    }
    expect(
      screen.getByRole("img", { name: /Connexions ouvertes en ce moment sur cette base/ }),
    ).toBeInTheDocument();
  });

  it("affiche l'erreur de chargement, avec « Réessayer »", async () => {
    const user = userEvent.setup();
    vi.mocked(systemApi.metrics).mockRejectedValueOnce(
      new ErreurApi(500, "INTERNAL", "Métriques indisponibles", null),
    );
    renderTab();
    expect(await screen.findByText("Métriques indisponibles")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText("Opérationnelle")).toBeInTheDocument();
  });
});
