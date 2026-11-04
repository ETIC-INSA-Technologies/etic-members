import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageTab } from "./StorageTab";
import { systemApi } from "../../api/system";
import { ErreurApi } from "@etic-insa/auth";
import type { StorageOverview, StoredFile } from "../../types/api";

let canManageMembers = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    hasPermission: (p: string) => p !== "eticmembers.members.manage" || canManageMembers,
  }),
}));
vi.mock("../../api/system", () => ({
  systemApi: {
    storage: vi.fn(),
    deleteStorageFile: vi.fn(),
    bulkDeleteStorageFiles: vi.fn(),
    readStorageFile: vi.fn(),
  },
}));

const ADA_ID = "11111111-1111-1111-1111-111111111111";
const GONE_ID = "22222222-2222-2222-2222-222222222222";

const PHOTO: StoredFile = {
  kind: "photo",
  filename: "ada.webp",
  size_bytes: 2048,
  modified_at: "2026-10-30T09:00:00Z",
  content_type: "image/webp",
  member_id: ADA_ID,
  member_label: "Ada Lovelace",
  member_account_type: "person",
  status: "referenced",
};
const ORPHAN: StoredFile = {
  kind: "membership_form",
  filename: "bulletin.pdf",
  size_bytes: 10_000,
  modified_at: "2026-10-29T09:00:00Z",
  content_type: "application/pdf",
  member_id: GONE_ID,
  member_label: null,
  member_account_type: null,
  status: "orphan",
};
const TEMP: StoredFile = {
  kind: "photo",
  filename: "upload.tmp",
  size_bytes: 10,
  modified_at: "2026-10-28T09:00:00Z",
  content_type: null,
  member_id: null,
  member_label: null,
  member_account_type: null,
  status: "temp",
};

const OVERVIEW: StorageOverview = {
  generated_at: "2026-10-30T10:00:00Z",
  available: true,
  directory: "/data/media",
  total_count: 3,
  total_size_bytes: 12_058,
  photos: { count: 2, size_bytes: 2058 },
  membership_forms: { count: 1, size_bytes: 10_000 },
  disk: { total_bytes: 100 * 1024 ** 3, used_bytes: 40 * 1024 ** 3, free_bytes: 60 * 1024 ** 3 },
  files: [PHOTO, ORPHAN, TEMP],
};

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
  render(<StorageTab />, { wrapper: Wrapper });
}

/** Le tableau chargé : il est là dès le chargement, en lignes fantômes. */
async function table() {
  const t = await screen.findByRole("table", { name: "Fichiers stockés" });
  await waitFor(() => expect(t).not.toHaveAttribute("aria-busy"));
  return t;
}

function fileNames(t: HTMLElement): string[] {
  return within(t)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector(".font-mono")?.textContent ?? "");
}

beforeEach(() => {
  canManageMembers = true;
  vi.mocked(systemApi.storage).mockReset().mockResolvedValue(OVERVIEW);
  vi.mocked(systemApi.deleteStorageFile)
    .mockReset()
    .mockResolvedValue({ deleted: true, was_referenced: false });
  vi.mocked(systemApi.bulkDeleteStorageFiles).mockReset().mockResolvedValue({ deleted: 2 } as never);
});

afterEach(() => cleanup());

describe("StorageTab", () => {
  it("résume le stockage et liste les fichiers, du plus récent au plus ancien", async () => {
    renderTab();
    const t = await table();
    expect(screen.getByText("Fichiers stockés", { selector: "[data-slot=card-description]" }))
      .toBeInTheDocument();
    expect(screen.getByText("60 Go")).toBeInTheDocument();
    expect(fileNames(t)).toEqual(["ada.webp", "bulletin.pdf", "upload.tmp"]);
    expect(within(t).getByRole("link", { name: "Ada Lovelace" })).toHaveAttribute(
      "href",
      `/members/${ADA_ID}`,
    );
    expect(within(t).getByText("Membre supprimé")).toBeInTheDocument();
    expect(screen.getByText("/data/media")).toBeInTheDocument();
  });

  it("trie au clic sur un en-tête", async () => {
    const user = userEvent.setup();
    renderTab();
    const t = await table();
    await user.click(within(t).getByRole("button", { name: /^Taille/ }));
    expect(fileNames(t)).toEqual(["upload.tmp", "ada.webp", "bulletin.pdf"]);
  });

  it("filtre par statut", async () => {
    const user = userEvent.setup();
    renderTab();
    const t = await table();
    await user.click(screen.getByRole("combobox", { name: "Filtrer par statut" }));
    await user.click(await screen.findByRole("option", { name: "Orphelins" }));
    await waitFor(() => expect(fileNames(t)).toEqual(["bulletin.pdf"]));
  });

  it("ne laisse pas supprimer un fichier temporaire, et dit pourquoi", async () => {
    renderTab();
    const t = await table();
    const caseTemp = within(t).getByRole("checkbox", { name: "Sélectionner upload.tmp" });
    expect(caseTemp).toHaveAccessibleDescription(/nettoyé automatiquement/);
    const ligne = within(t).getByText("upload.tmp").closest("tr") as HTMLElement;
    expect(within(ligne).queryByRole("button", { name: "Supprimer ce fichier" })).toBeNull();
  });

  it("réserve la suppression d'un fichier référencé à la gestion des membres", async () => {
    canManageMembers = false;
    renderTab();
    const t = await table();
    const photo = within(t).getByText("ada.webp").closest("tr") as HTMLElement;
    expect(within(photo).queryByRole("button", { name: "Supprimer ce fichier" })).toBeNull();
    expect(within(photo).getByRole("checkbox")).toHaveAccessibleDescription(
      /requiert la gestion des membres/,
    );
    const orphelin = within(t).getByText("bulletin.pdf").closest("tr") as HTMLElement;
    expect(within(orphelin).getByRole("button", { name: "Supprimer ce fichier" })).toBeInTheDocument();
  });

  it("supprime un fichier référencé après confirmation", async () => {
    const user = userEvent.setup();
    renderTab();
    const t = await table();
    const photo = within(t).getByText("ada.webp").closest("tr") as HTMLElement;
    await user.click(within(photo).getByRole("button", { name: "Supprimer ce fichier" }));

    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le fichier" });
    expect(dialogue).toHaveTextContent(
      "Supprimer définitivement photo de profil de Ada Lovelace ? La référence du membre sera également retirée. Cette action est irréversible.",
    );
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    await waitFor(() =>
      expect(systemApi.deleteStorageFile).toHaveBeenCalledWith("photo", ADA_ID),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("garde le dialogue ouvert et affiche l'erreur d'une suppression refusée", async () => {
    const user = userEvent.setup();
    vi.mocked(systemApi.deleteStorageFile).mockRejectedValue(
      new ErreurApi(403, "FORBIDDEN", "Suppression refusée", null),
    );
    renderTab();
    const t = await table();
    const orphelin = within(t).getByText("bulletin.pdf").closest("tr") as HTMLElement;
    await user.click(within(orphelin).getByRole("button", { name: "Supprimer ce fichier" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer le fichier" });
    expect(dialogue).toHaveTextContent(
      "Supprimer définitivement ce fichier (bulletin.pdf) ? Cette action est irréversible.",
    );
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    expect(await within(dialogue).findByText("Suppression refusée")).toBeInTheDocument();
  });

  it("supprime la sélection après confirmation", async () => {
    const user = userEvent.setup();
    renderTab();
    const t = await table();
    await user.click(
      within(t).getByRole("checkbox", {
        name: "Sélectionner tous les fichiers supprimables de la page",
      }),
    );
    expect(screen.getByText("2 fichiers sélectionnés")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Supprimer la sélection" }));

    const dialogue = await screen.findByRole("alertdialog", {
      name: "Supprimer les fichiers sélectionnés",
    });
    expect(dialogue).toHaveTextContent(
      "Supprimer définitivement 2 fichiers ? Cette action est irréversible. Les références des membres concernés seront également retirées.",
    );
    await user.click(within(dialogue).getByRole("button", { name: "Supprimer" }));
    await waitFor(() =>
      expect(systemApi.bulkDeleteStorageFiles).toHaveBeenCalledWith([
        { kind: "photo", member_id: ADA_ID },
        { kind: "membership_form", member_id: GONE_ID },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("prévisualise un fichier depuis son nom", async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => "blob:apercu");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    vi.mocked(systemApi.readStorageFile).mockResolvedValue(new Blob(["x"], { type: "image/webp" }));
    renderTab();
    const t = await table();
    await user.click(within(t).getByRole("button", { name: "ada.webp" }));

    const dialogue = await screen.findByRole("dialog", {
      name: "Photo de profil — Ada Lovelace",
    });
    expect(await within(dialogue).findByRole("img")).toHaveAttribute("src", "blob:apercu");
    expect(within(dialogue).getByRole("link", { name: "Télécharger" })).toHaveAttribute(
      "download",
      "ada.webp",
    );
    expect(systemApi.readStorageFile).toHaveBeenCalledWith(
      "photo",
      ADA_ID,
      expect.any(AbortSignal),
    );
    vi.unstubAllGlobals();
  });

  it("garde la forme de l'onglet pendant le chargement, annoncé une seule fois", () => {
    vi.mocked(systemApi.storage).mockReturnValue(new Promise(() => {}));
    renderTab();
    expect(screen.getAllByText("Chargement…")).toHaveLength(1);
    // Le vrai tableau, en lignes fantômes, sous la vraie barre d'outils.
    expect(screen.getByRole("table", { name: "Fichiers stockés" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByRole("combobox", { name: "Filtrer par statut" })).toBeInTheDocument();
    // Les quatre vraies tuiles, libellés compris, valeurs en barres.
    expect(document.querySelectorAll("[data-slot=stat-tile]")).toHaveLength(4);
    expect(screen.getByText("Espace disque libre")).toBeInTheDocument();
    expect(screen.queryByText(/0 fichier/)).not.toBeInTheDocument();
  });

  it("dit quand le répertoire de stockage est introuvable", async () => {
    vi.mocked(systemApi.storage).mockResolvedValue({ ...OVERVIEW, available: false, files: [] });
    renderTab();
    expect(await screen.findByText("Aucun média stocké sur ce serveur")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("affiche l'erreur de chargement", async () => {
    vi.mocked(systemApi.storage).mockRejectedValue(
      new ErreurApi(500, "INTERNAL", "Inventaire indisponible", null),
    );
    renderTab();
    expect(await screen.findByText("Inventaire indisponible")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });
});
