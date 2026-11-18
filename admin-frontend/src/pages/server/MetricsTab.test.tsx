import type { ReactNode } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsTab } from "./MetricsTab";
import { systemApi } from "../../api/system";
import { ErreurApi } from "@etic-insa/auth";
import { formaterPourcentage } from "@etic-insa/ui";
import type { CpuHistory, SystemMetrics } from "../../types/api";

vi.mock("../../api/system", () => ({
  systemApi: { metrics: vi.fn(), cpuHistory: vi.fn() },
}));

const HISTORY: CpuHistory = {
  sample_seconds: 30,
  bucket_seconds: 180,
  points: [
    { at: "2026-10-30T09:00:00Z", avg: 0.2, max: 0.3 },
    { at: "2026-10-30T09:03:00Z", avg: 0.6, max: 0.9 },
  ],
};

const GO = 1024 ** 3;
// Comme à l'écran (`formaterPourcentage`, espace insécable avant « % »).
const PCT_25 = formaterPourcentage(0.25);
const PCT_95 = formaterPourcentage(0.95);

const METRICS: SystemMetrics = {
  generated_at: "2026-10-30T09:15:00Z",
  app: { environment: "production", python_version: "3.13.1", uptime_seconds: 3 * 86400 + 3600 },
  system: {
    cpu_count: 4,
    load_1m: 3.8,
    load_5m: 1,
    load_15m: 0.5,
    memory: { total_bytes: 8 * GO, available_bytes: 6 * GO },
    disks: [
      { roles: ["system", "media"], total_bytes: 100 * GO, used_bytes: 95 * GO, free_bytes: 5 * GO },
    ],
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
  return client;
}

beforeEach(() => {
  vi.mocked(systemApi.metrics).mockReset().mockResolvedValue(METRICS);
  vi.mocked(systemApi.cpuHistory).mockReset().mockResolvedValue(HISTORY);
});

afterEach(() => cleanup());

describe("MetricsTab", () => {
  it("garde la forme de l'onglet pendant le chargement, annoncé une seule fois", () => {
    vi.mocked(systemApi.metrics).mockReturnValue(new Promise(() => {}));
    renderTab();
    expect(screen.getAllByText("Chargement…")).toHaveLength(1);
    // Verdict, les quatre vraies tuiles, cartes « Système » et « Base de données ».
    const zone = document.querySelector("[aria-hidden][inert]") as HTMLElement;
    expect(zone.querySelectorAll("[data-slot=stat-tile]")).toHaveLength(4);
    expect(zone).toHaveTextContent("API en ligne depuis");
    // Les titres de carte (ceux des tuiles portent leur valeur).
    const titres = zone.querySelectorAll("[data-slot=card-title][role=heading]");
    expect(Array.from(titres, (titre) => titre.textContent)).toEqual([
      "Système",
      "Base de données",
    ]);
    expect(zone.querySelector("[data-slot=detail-list]")).toHaveTextContent("Moteur");
  });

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
    const liste = screen.getByRole("list", { name: "Points d'attention" });
    const points = within(liste).getAllByRole("listitem").map((li) => li.textContent);
    expect(points).toEqual([
      "3 erreurs ouvertes, dont 1 critique",
      "Sauvegardes en retard",
      `Processeur à ${PCT_95}`,
      `Disque à ${PCT_95}`,
    ]);
    expect(screen.getByRole("link", { name: "3 erreurs ouvertes, dont 1 critique" })).toHaveAttribute(
      "href",
      "/server?tab=errors",
    );
    // La mémoire, à 25 %, n'est pas un point d'attention.
    expect(points.join(" ")).not.toMatch(/Mémoire/);
  });

  it("n'affiche aucun panneau quand rien n'appelle l'attention", async () => {
    vi.mocked(systemApi.metrics).mockResolvedValue({
      ...METRICS,
      system: {
        ...METRICS.system,
        load_1m: 0.4,
        disks: [
          { roles: ["system", "media"], total_bytes: 100 * GO, used_bytes: 40 * GO, free_bytes: 60 * GO },
        ],
      },
      incidents: { open_critical: 0, open_error: 0, open_warning: 0, last_24h: 0 },
      backups: { ...METRICS.backups, db_backup_overdue: false },
    });
    renderTab();
    // Tuiles et jauges disent déjà chacune que tout va bien : pas de bandeau en doublon.
    expect(await screen.findByText("À jour")).toBeInTheDocument();
    expect(screen.queryByText(/fonctionne normalement|point.* d'attention/)).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Points d'attention" })).not.toBeInTheDocument();
  });

  it("montre mémoire et disque en anneaux colorés, l'état dans leur nom et sans badge", async () => {
    renderTab();
    expect(await screen.findByRole("img", { name: `Mémoire (RAM) : ${PCT_25}, normale` })).toBeInTheDocument();
    const carteMemoire = screen.getByRole("group", { name: "Mémoire (RAM)" });
    // L'anneau est déjà coloré : pas de badge d'état en plus.
    expect(within(carteMemoire).queryByText("Normale")).not.toBeInTheDocument();
    expect(within(carteMemoire).getByText("25 %")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: `Disque : ${PCT_95}, critique` })).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Disque" })).queryByText("Critique")).not.toBeInTheDocument();
    expect(screen.getByText("95 Go sur 100 Go")).toBeInTheDocument();
    expect(within(carteMemoire).getByText("2 Go sur 8 Go")).toBeInTheDocument();
  });

  it("montre un anneau par disque quand système et fichiers sont sur deux disques", async () => {
    vi.mocked(systemApi.metrics).mockResolvedValue({
      ...METRICS,
      system: {
        ...METRICS.system,
        disks: [
          { roles: ["system"], total_bytes: 100 * GO, used_bytes: 40 * GO, free_bytes: 60 * GO },
          { roles: ["media"], total_bytes: 50 * GO, used_bytes: 47.5 * GO, free_bytes: 2.5 * GO },
        ],
      },
    });
    renderTab();
    const systeme = await screen.findByRole("group", { name: "Disque système" });
    expect(within(systeme).getByText("40 Go sur 100 Go")).toBeInTheDocument();
    const fichiers = screen.getByRole("group", { name: "Disque des données" });
    expect(within(fichiers).getByRole("img", { name: `Disque des données : ${PCT_95}, critique` })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Disque" })).not.toBeInTheDocument();
    // Le point d'attention nomme le disque en cause.
    const liste = screen.getByRole("list", { name: "Points d'attention" });
    const points = within(liste).getAllByRole("listitem").map((li) => li.textContent);
    expect(points).toContain(`Disque des données à ${PCT_95}`);
  });

  it("montre la charge du processeur et sa courbe sur la période choisie", async () => {
    const user = userEvent.setup();
    renderTab();
    const carte = await screen.findByRole("group", { name: "Processeur" });
    expect(within(carte).getByText("95 %")).toBeInTheDocument();
    expect(within(carte).getByText("Critique")).toBeInTheDocument();
    // 6 h par défaut : moyenne des deux tranches (20 et 60 %), pic 90 %.
    expect(
      await within(carte).findByRole("img", { name: "Charge processeur sur 6 h : moyenne 40 %, pic 90 %" }),
    ).toBeInTheDocument();
    expect(systemApi.cpuHistory).toHaveBeenLastCalledWith(6, expect.anything());
    // La moyenne de la période s'affiche à côté de la charge du moment.
    expect(within(carte).getByText(/^Moyenne sur 6 h :/)).toHaveTextContent("Moyenne sur 6 h : 40 %");
    // La légende nomme chaque trait ; le seuil s'explique par une bulle.
    expect(within(carte).getByText("Charge moyenne par tranche de 3 min")).toBeInTheDocument();
    expect(within(carte).getByText("Pic de la tranche")).toBeInTheDocument();
    expect(within(carte).getByText("Seuil critique (90 %)")).toBeInTheDocument();
    expect(within(carte).getByRole("img", { name: /^Seuil critique : au-delà de 90 %/ })).toBeInTheDocument();

    await user.click(within(carte).getByRole("button", { name: "1 h" }));
    expect(systemApi.cpuHistory).toHaveBeenLastCalledWith(1, expect.anything());
  });

  it("date la moyenne de son premier relevé quand l'historique est plus court que la période", async () => {
    // API redémarrée il y a 30 min : la moyenne ne couvre pas les 6 h demandées.
    const debut = Date.now() - 30 * 60_000;
    vi.mocked(systemApi.cpuHistory).mockResolvedValue({
      ...HISTORY,
      points: [
        { at: new Date(debut).toISOString(), avg: 0.1, max: 0.2 },
        { at: new Date(debut + 180_000).toISOString(), avg: 0.3, max: 0.4 },
      ],
    });
    renderTab();
    const carte = await screen.findByRole("group", { name: "Processeur" });
    const heure = new Date(debut).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    expect(await within(carte).findByText(/^Moyenne depuis/)).toHaveTextContent(`Moyenne depuis ${heure} : 20 %`);
  });

  it("garde « sur 1 h » quand le premier point tombe un peu après le début de la fenêtre", async () => {
    // Historique complet en vue 1 h (tranches de 30 s) : premier relevé 30 s après le début,
    // daté au milieu de sa tranche, soit 45 s après — plus d'une tranche, sans être un
    // historique tronqué.
    const user = userEvent.setup();
    const debut = Date.now() - 3600_000 + 45_000;
    vi.mocked(systemApi.cpuHistory).mockResolvedValue({
      sample_seconds: 30,
      bucket_seconds: 30,
      points: [
        { at: new Date(debut).toISOString(), avg: 0.1, max: 0.2 },
        { at: new Date(debut + 30_000).toISOString(), avg: 0.3, max: 0.4 },
      ],
    });
    renderTab();
    const carte = await screen.findByRole("group", { name: "Processeur" });
    await user.click(within(carte).getByRole("button", { name: "1 h" }));
    expect(await within(carte).findByText(/^Moyenne sur 1 h/)).toHaveTextContent("Moyenne sur 1 h : 20 %");
  });

  it("dit que l'historique se constitue tant qu'il manque des relevés", async () => {
    vi.mocked(systemApi.cpuHistory).mockResolvedValue({ ...HISTORY, points: HISTORY.points.slice(0, 1) });
    renderTab();
    expect(await screen.findByText(/Historique en cours de constitution/)).toBeInTheDocument();
  });

  it("dit le nombre de cœurs sous la charge du processeur", async () => {
    renderTab();
    const carte = await screen.findByRole("group", { name: "Processeur" });
    expect(within(carte).getByText("4 cœurs")).toBeInTheDocument();
  });

  it("garde la courbe affichée quand un rafraîchissement échoue", async () => {
    const client = renderTab();
    const carte = await screen.findByRole("group", { name: "Processeur" });
    await within(carte).findByRole("img", { name: /^Charge processeur sur 6 h/ });
    vi.mocked(systemApi.cpuHistory).mockRejectedValue(
      new ErreurApi(500, "INTERNAL", "Indisponible", null),
    );
    await act(() => client.refetchQueries({ queryKey: ["system-cpu-history"] }));
    expect(client.getQueryState(["system-cpu-history", 6])?.status).toBe("error");
    expect(within(carte).getByRole("img", { name: /^Charge processeur sur 6 h/ })).toBeInTheDocument();
    expect(within(carte).queryByText("Historique indisponible.")).not.toBeInTheDocument();
  });

  it("garde la charge brute sans nombre de cœurs, et dit quand elle manque", async () => {
    vi.mocked(systemApi.metrics).mockResolvedValueOnce({
      ...METRICS,
      system: { ...METRICS.system, cpu_count: null },
    });
    renderTab();
    expect(await screen.findByText("Charge brute sur 1 min : 3.80 (nombre de cœurs inconnu)")).toBeInTheDocument();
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
    // Le libellé est déjà dans le squelette : attendre la valeur.
    expect(await screen.findByText("PostgreSQL")).toBeInTheDocument();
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
