import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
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
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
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
    expect(screen.getByRole("link", { name: /Sauvegardes/ })).toHaveAttribute(
      "href",
      "/server?tab=backups",
    );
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

  it("montre l'occupation de la mémoire et du disque en jauges", async () => {
    renderTab();
    const memoire = await screen.findByRole("progressbar", { name: "Mémoire (RAM)" });
    expect(memoire).toHaveAttribute("aria-valuenow", "25");
    const disque = screen.getByRole("progressbar", { name: "Disque" });
    expect(disque).toHaveAttribute("aria-valuenow", "95");
    expect(screen.getByText(/\(95 %\)/)).toBeInTheDocument();
  });

  it("rapporte la charge CPU au nombre de cœurs", async () => {
    renderTab();
    expect(await screen.findByText(/4 cœurs/)).toBeInTheDocument();
    expect(screen.getByText("Moteur").nextElementSibling).toHaveTextContent("PostgreSQL 17");
    // Zéro connexion est une valeur, pas une absence.
    expect(screen.getByText("Connexions actives").nextElementSibling).toHaveTextContent("0");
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
