import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackupsTab } from "./BackupsTab";
import { systemApi } from "../../api/system";
import { ErreurApi } from "@etic-insa/auth";
import type { BackupRun, BackupsOverview } from "../../types/api";

let canManageSettings = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: (p: string) => p !== "eticmembers.settings.manage" || canManageSettings,
  }),
}));
vi.mock("../../api/system", () => ({
  systemApi: { backups: vi.fn(), runBackup: vi.fn() },
}));

const HIER = "2026-10-30T03:00:00Z";
const AVANT_HIER = "2026-10-29T03:00:00Z";

const OVERVIEW: BackupsOverview = {
  generated_at: "2026-10-30T10:00:00Z",
  storage: {
    configured: true,
    problem: null,
    endpoint_url: "https://s3.example.com",
    bucket: "etic-backups",
    prefix: "prod",
    encrypted: true,
    reachable: true,
    error: null,
    checked_at: "2026-10-30T10:00:00Z",
    artifact_count: 4,
    incomplete_count: 0,
    total_size_bytes: 4096,
    last_upload_at: HIER,
    foreign: [{ key: "prod/notes.txt", size_bytes: 12, last_modified: AVANT_HIER }],
  },
  database: {
    available: true,
    max_count: 7,
    cron: "0 3 * * *",
    next_run_at: "2026-10-31T03:00:00Z",
    count: 3,
    total_size_bytes: 3072,
    last_backup_at: HIER,
    overdue: false,
    databases: [
      { name: "etic", count: 2, total_size_bytes: 2048, last_size_bytes: 1024, last_backup_at: HIER, overdue: false },
      { name: "globals", count: 1, total_size_bytes: 1024, last_size_bytes: 1024, last_backup_at: HIER, overdue: false },
    ],
    databases_source: "instance",
    last_run: null,
    backups: [
      { name: "etic-20261030.dump.enc", database: "etic", taken_at: HIER, uploaded_at: HIER, size_bytes: 1024, complete: true },
      { name: "etic-20261029.dump.enc", database: "etic", taken_at: AVANT_HIER, uploaded_at: AVANT_HIER, size_bytes: 1024, complete: false },
      { name: "globals-20261030.sql.enc", database: "globals", taken_at: HIER, uploaded_at: HIER, size_bytes: 1024, complete: true },
    ],
  },
  media: {
    available: true,
    cron: "30 3 * * *",
    next_run_at: "2026-10-31T03:30:00Z",
    max_count: 5,
    count: 1,
    total_size_bytes: 1024,
    last_backup_at: HIER,
    overdue: false,
    last_run: null,
    archives: [
      { name: "media-20261030.tar.gz.enc", taken_at: HIER, uploaded_at: HIER, size_bytes: 1024, file_count: 1234, complete: true },
    ],
  },
};

function run(extra: Partial<BackupRun>): BackupRun {
  return {
    id: "run-1",
    target: "database",
    status: "pending",
    database_name: null,
    size_bytes: null,
    requested_at: "2026-10-30T09:00:00Z",
    started_at: null,
    finished_at: null,
    message: null,
    ...extra,
  };
}

function renderTab() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  }
  render(<BackupsTab />, { wrapper: Wrapper });
}

beforeEach(() => {
  canManageSettings = true;
  vi.mocked(systemApi.backups).mockReset().mockResolvedValue(OVERVIEW);
  vi.mocked(systemApi.runBackup).mockReset().mockResolvedValue(run({}));
});

afterEach(() => cleanup());

describe("BackupsTab", () => {
  it("garde la forme de l'onglet pendant le chargement, annoncé une seule fois", () => {
    vi.mocked(systemApi.backups).mockReturnValue(new Promise(() => {}));
    renderTab();
    expect(screen.getAllByText("Chargement…")).toHaveLength(1);
    // Les trois cartes (bases, médias, stockage), le tableau des bases, sans bouton actif.
    expect(document.querySelectorAll("[data-slot=card-title]")).toHaveLength(3);
    expect(document.querySelector("[data-slot=table]")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("donne le verdict et l'état de chaque base", async () => {
    renderTab();
    expect(await screen.findByText("Tout est sauvegardé")).toBeInTheDocument();
    const bases = screen.getByRole("table", { name: "Sauvegardes par base" });
    const globals = within(bases).getByText("(rôles & accès)").closest("tr") as HTMLElement;
    expect(globals).toHaveTextContent("À jour");
    expect(globals).toHaveTextContent("1 / 7");
    expect(screen.getByText("7 copies par base", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Opérationnel")).toBeInTheDocument();
  });

  it("lance la sauvegarde des bases et des médias", async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(await screen.findByRole("button", { name: "Sauvegarder maintenant" }));
    await waitFor(() => expect(systemApi.runBackup).toHaveBeenCalledWith("database"));
    expect(systemApi.runBackup).toHaveBeenCalledWith("media");
    expect(systemApi.runBackup).toHaveBeenCalledTimes(2);
  });

  it("garde le bouton occupé tant que le service n'a pas fini", async () => {
    vi.mocked(systemApi.backups).mockResolvedValue({
      ...OVERVIEW,
      database: { ...OVERVIEW.database, last_run: run({ status: "pending" }) },
    });
    renderTab();
    const bouton = await screen.findByRole("button", { name: "Sauvegarde en cours…" });
    // Occupé mais focalisable : `aria-disabled` plutôt que `disabled`.
    expect(bouton).toHaveAttribute("aria-disabled", "true");
    expect(bouton).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Demande transmise au service de sauvegarde…")).toBeInTheDocument();
  });

  it("dit l'échec de la dernière sauvegarde forcée", async () => {
    vi.mocked(systemApi.backups).mockResolvedValue({
      ...OVERVIEW,
      media: {
        ...OVERVIEW.media,
        last_run: run({ target: "media", status: "failed", message: "Disque plein." }),
      },
    });
    renderTab();
    const echec = await screen.findByText(/Sauvegarde des médias lancée le .* : Disque plein\./);
    expect(echec).toHaveTextContent("Échec");
  });

  it("affiche le refus d'une sauvegarde forcée", async () => {
    const user = userEvent.setup();
    vi.mocked(systemApi.runBackup).mockRejectedValue(
      new ErreurApi(409, "CONFLICT", "Une sauvegarde est déjà en cours", null),
    );
    renderTab();
    await user.click(await screen.findByRole("button", { name: "Sauvegarder maintenant" }));
    expect(await screen.findByText("Une sauvegarde est déjà en cours")).toBeInTheDocument();
  });

  it("sans stockage configuré, le dit et n'offre pas de sauvegarde", async () => {
    vi.mocked(systemApi.backups).mockResolvedValue({
      ...OVERVIEW,
      storage: { ...OVERVIEW.storage, configured: false, reachable: false },
      database: { ...OVERVIEW.database, available: false },
      media: { ...OVERVIEW.media, available: false },
    });
    renderTab();
    expect(await screen.findByText("Sauvegardes non configurées")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sauvegarder maintenant" })).toBeDisabled();
    expect(screen.getAllByText("Aucun stockage de sauvegarde configuré")).toHaveLength(3);
    expect(screen.getAllByText("Indisponible")).toHaveLength(2);
    expect(screen.getByText("Non configuré")).toBeInTheDocument();
  });

  it("déplie l'inventaire des fichiers, envois interrompus expliqués", async () => {
    const user = userEvent.setup();
    renderTab();
    const repli = await screen.findByRole("button", { name: "Détail des 3 fichiers conservés" });
    expect(screen.queryByRole("table", { name: "Fichiers de sauvegarde des bases" })).toBeNull();
    await user.click(repli);
    const fichiers = await screen.findByRole("table", { name: "Fichiers de sauvegarde des bases" });
    const interrompu = within(fichiers).getByText("etic-20261029.dump.enc").closest("tr") as HTMLElement;
    expect(interrompu).toHaveTextContent("Envoi interrompu");
    expect(interrompu).toHaveTextContent(/l'envoi a été interrompu. Cet artefact ne restaurera rien/);
  });

  it("déplie la marche à suivre pour restaurer et les objets étrangers", async () => {
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", {
        name: "Détails techniques et marche à suivre pour restaurer",
      }),
    );
    expect(await screen.findByText("python -m app.maintenance.restore --list")).toBeInTheDocument();
    expect(screen.getByText("Sans cette clé, rien n'est restaurable")).toBeInTheDocument();
    const etrangers = screen.getByRole("table", { name: "Objets étrangers aux sauvegardes" });
    expect(within(etrangers).getByText("prod/notes.txt")).toBeInTheDocument();
  });

  it("renvoie aux réglages seulement à qui peut les modifier", async () => {
    renderTab();
    expect(await screen.findByRole("link", { name: "Réglages" })).toHaveAttribute(
      "href",
      "/settings",
    );
    cleanup();
    canManageSettings = false;
    renderTab();
    await screen.findByText("Tout est sauvegardé");
    expect(screen.queryByRole("link", { name: "Réglages" })).not.toBeInTheDocument();
  });

  it("affiche l'erreur de chargement", async () => {
    vi.mocked(systemApi.backups).mockRejectedValue(
      new ErreurApi(500, "INTERNAL", "Inventaire des sauvegardes indisponible", null),
    );
    renderTab();
    expect(await screen.findByText("Inventaire des sauvegardes indisponible")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });
});
