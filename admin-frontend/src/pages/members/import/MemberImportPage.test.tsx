import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemberImportPage } from "./MemberImportPage";
import { membersApi } from "../../../api/members";
import type {
  MemberImportDraft,
  MemberImportFieldSpec,
  MemberImportPlanRequest,
  MemberImportPreviewResponse,
  MemberImportSchemaResponse,
} from "../../../types/api";

const perms = new Set<string>();
const logout = vi.fn().mockResolvedValue(undefined);

vi.mock("../../../auth/AuthContext", () => ({
  useAuth: () => ({
    me: { member_id: "moi" },
    hasPermission: (p: string) => perms.has(p),
    logout,
  }),
}));
vi.mock("../../../api/members", () => ({
  membersApi: {
    importSchema: vi.fn(),
    importDraft: vi.fn(),
    saveImportDraft: vi.fn(),
    deleteImportDraft: vi.fn(),
    validateImport: vi.fn(),
    commitImport: vi.fn(),
  },
}));
vi.mock("../../../api/positions", () => ({
  positionsApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        { id: "pos-tresorier", name: "Trésorier", pole: "bureau" },
        { id: "pos-dev", name: "Développeur", pole: "dsi" },
      ],
    }),
  },
}));
vi.mock("../../../api/poles", () => ({
  polesApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        { code: "bureau", name: "Bureau" },
        { code: "dsi", name: "DSI" },
      ],
    }),
  },
}));
vi.mock("../../../api/mandate", () => ({
  mandateApi: { mandateYears: vi.fn().mockResolvedValue({ current: "2026-2027", years: [] }) },
}));

function field(
  key: string,
  label: string,
  kind: MemberImportFieldSpec["kind"],
  csvHeaders: string[],
  required = false,
): MemberImportFieldSpec {
  return {
    key,
    label,
    kind,
    required,
    csv_headers: csvHeaders,
    max_length: 255,
    options: null,
    option_aliases: null,
    help: null,
  };
}

const SCHEMA: MemberImportSchemaResponse = {
  fields: [
    field("email", "E-mail", "email", ["Email Address"], true),
    field("first_name", "Prénom", "text", ["First Name"]),
    field("last_name", "Nom", "text", ["Last Name"]),
    field("phone", "Téléphone", "phone", ["Mobile Phone"]),
  ],
  position_column: field("position", "Poste", "text", ["Poste"]),
  max_rows: 500,
  sample_headers: ["Email Address"],
  sample_rows: [],
  etic_sample_headers: ["email"],
  etic_sample_rows: [],
};

/** Le serveur valide : toutes les lignes créent, sauf celles que le test fait exister. */
function plan(request: MemberImportPlanRequest): MemberImportPreviewResponse {
  const rows = (request.rows ?? []).map((row) => ({
    key: row.key,
    mode: row.mode,
    action: row.mode === "skip" ? ("skip" as const) : ("create" as const),
    values: row.values,
    field_errors: {},
    errors: [],
    existing: null,
    conflicts: [],
    position_id: row.position_id ?? null,
    position: null,
    current_position: null,
    position_error: null,
    mandate_action: null,
  }));
  const toCreate = rows.filter((row) => row.action === "create").length;
  return {
    rows,
    counts: {
      total: rows.length,
      to_create: toCreate,
      to_update: 0,
      unchanged: 0,
      skipped: rows.length - toCreate,
      invalid: 0,
      duplicates: 0,
      mandates_to_create: 0,
    },
    errors: [],
    can_commit: true,
    filled_fields: ["email", "first_name", "last_name"],
    mandate_year: "2026-2027",
  } as MemberImportPreviewResponse;
}

function renderPage() {
  const router = createMemoryRouter(
    [
      { path: "/members/import", element: <MemberImportPage /> },
      { path: "/members", element: <h1>Comptes membres</h1> },
      { path: "/login", element: <h1>Connexion</h1> },
    ],
    { initialEntries: ["/members/import"] },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function csvFile(text: string, name = "membres.csv") {
  return new File([text], name, { type: "text/csv" });
}

const CSV =
  "Email Address,First Name,Last Name\n" +
  "ada@example.com,Ada,Lovelace\n" +
  "alan@example.com,Alan,Turing\n";

async function upload(container: HTMLElement, file: File) {
  const user = userEvent.setup();
  // Pendant le chargement des champs, la zone est déjà là mais désactivée.
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Choisir un fichier" })).toBeEnabled(),
  );
  await user.upload(container.querySelector<HTMLInputElement>("input[type=file]")!, file);
  return user;
}

beforeEach(() => {
  perms.clear();
  perms.add("eticmembers.members.manage");
  vi.mocked(membersApi.importSchema).mockResolvedValue(SCHEMA);
  vi.mocked(membersApi.importDraft).mockResolvedValue({ draft: null });
  vi.mocked(membersApi.saveImportDraft).mockResolvedValue({ draft: null });
  vi.mocked(membersApi.validateImport).mockImplementation(async (request) => plan(request));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MemberImportPage", () => {
  it("refuse l'accès sans la permission de gérer les membres", () => {
    perms.clear();
    renderPage();
    expect(screen.getByText(/pour importer des membres/)).toBeInTheDocument();
    expect(membersApi.importSchema).not.toHaveBeenCalled();
  });

  it("pendant le chargement des champs : l'en-tête de la page et une seule annonce", () => {
    vi.mocked(membersApi.importSchema).mockImplementation(() => new Promise<never>(() => {}));
    renderPage();
    const titre = screen.getByRole("heading", { level: 1, name: "Importer des membres" });
    // Dans le conteneur de la page, comme la page chargée (marges comprises).
    expect(titre.closest('[data-slot="page-container"]')).not.toBeNull();
    expect(screen.getAllByText("Chargement…")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Quitter" })).toBeEnabled();
  });

  it("si les champs ne se chargent pas : le bandeau d'erreur dans la page, avec Réessayer", async () => {
    vi.mocked(membersApi.importSchema).mockRejectedValue(new Error("Erreur serveur"));
    renderPage();
    const reessayer = await screen.findByRole("button", { name: "Réessayer" });
    expect(reessayer.closest('[data-slot="page-container"]')).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeInTheDocument();
  });

  it("importe un fichier : lecture, vérification, récapitulatif, enregistrement", async () => {
    vi.mocked(membersApi.commitImport).mockResolvedValue({
      created: 2,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      mandates_created: 0,
      skipped_rows: [],
      self_disabled: false,
    });
    const { container } = renderPage();
    const user = await upload(container, csvFile(CSV));

    // Le tableau reprend les lignes du fichier, une cellule éditable par champ.
    const table = await screen.findByRole("table", { name: "Lignes à importer" });
    expect(within(table).getAllByRole("textbox", { name: "E-mail" }).map((i) => (i as HTMLInputElement).value)).toEqual([
      "ada@example.com",
      "alan@example.com",
    ]);
    expect(screen.getByText(/Fichier « membres.csv »/)).toBeInTheDocument();
    // Les colonnes reconnues et le champ que le fichier ne renseigne pas.
    expect(screen.getByText("Champs non renseignés par le fichier")).toBeInTheDocument();

    // La vérification serveur (temporisée) classe les lignes : deux créations.
    await waitFor(() => expect(within(table).getAllByText("Création")).toHaveLength(2), {
      timeout: 3000,
    });
    // Les compteurs du titre s'accordent.
    expect(screen.getByText("2 créations")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    const recap = await screen.findByRole("alertdialog", { name: "Confirmer l'import" });
    expect(within(recap).getByText(/2 lignes seront écrites en base/)).toBeInTheDocument();
    expect(within(recap).getByText("Ada Lovelace")).toBeInTheDocument();

    await user.click(within(recap).getByRole("button", { name: "Confirmer l'import" }));

    const done = await screen.findByRole("dialog", { name: "Import terminé" });
    // Le commit rejoue le plan confirmé, ligne par ligne, avec l'action annoncée.
    const sent = vi.mocked(membersApi.commitImport).mock.calls[0][0];
    expect(sent.file_name).toBe("membres.csv");
    expect(sent.rows?.map((row) => [row.values.email, row.expected_action])).toEqual([
      ["ada@example.com", "create"],
      ["alan@example.com", "create"],
    ]);
    // Le brouillon est écrit avant le commit, qui le marque terminé.
    expect(membersApi.saveImportDraft).toHaveBeenCalled();

    await user.click(within(done).getByRole("button", { name: "Retour aux membres" }));
    expect(await screen.findByRole("heading", { name: "Comptes membres" })).toBeInTheDocument();
  });

  it("déconnecte l'admin dont l'import a désactivé le propre compte", async () => {
    vi.mocked(membersApi.commitImport).mockResolvedValue({
      created: 0,
      updated: 2,
      unchanged: 0,
      skipped: 0,
      mandates_created: 0,
      skipped_rows: [],
      self_disabled: true,
    });
    const { container } = renderPage();
    const user = await upload(container, csvFile(CSV));
    const table = await screen.findByRole("table", { name: "Lignes à importer" });
    await waitFor(() => expect(within(table).getAllByText("Création")).toHaveLength(2), {
      timeout: 3000,
    });
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    const recap = await screen.findByRole("alertdialog", { name: "Confirmer l'import" });
    await user.click(within(recap).getByRole("button", { name: "Confirmer l'import" }));

    // Session révoquée : pas de bilan (une requête de plus ouvrirait « Session expirée »), la
    // page de connexion dit pourquoi.
    expect(await screen.findByRole("heading", { name: "Connexion" })).toBeInTheDocument();
    expect(logout).toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Import terminé" })).not.toBeInTheDocument();
  });

  it("propose de reprendre un import en cours, et le reprend au même point", async () => {
    vi.mocked(membersApi.importDraft).mockResolvedValue({
      draft: {
        version: 3,
        file_name: "membres.csv",
        completed_at: null,
        updated_at: "2026-10-30T14:30:00Z",
        updated_by: "m-grace",
        updated_by_label: "Grace Hopper",
        payload: {
          rows: [
            {
              key: "row-1",
              mode: "import",
              values: { email: "ada@example.com", first_name: "Ada", last_name: "Lovelace" },
              position_id: null,
              position_name: null,
            },
          ],
          mapped_columns: { "Email Address": "email" },
          ignored_columns: [],
        },
      } as MemberImportDraft,
    });
    const user = userEvent.setup();
    renderPage();

    const dialog = await screen.findByRole("dialog", { name: "Import en cours" });
    expect(dialog).toHaveTextContent(/du fichier « membres\.csv » est en cours \(1 ligne\)/);
    expect(dialog).toHaveTextContent(/par Grace Hopper/);
    await user.click(within(dialog).getByRole("button", { name: "Reprendre au même point" }));

    const table = await screen.findByRole("table", { name: "Lignes à importer" });
    expect(within(table).getByRole("textbox", { name: "E-mail" })).toHaveValue("ada@example.com");
    expect(screen.queryByRole("dialog", { name: "Import en cours" })).not.toBeInTheDocument();
  });

  it("refuse un fichier qui n'est pas un CSV, sans rien lire", async () => {
    const { container } = renderPage();
    await upload(container, new File(["x"], "membres.xlsx", { type: "application/vnd.ms-excel" }));
    expect(
      await screen.findByText(/« membres.xlsx » n'est pas un fichier CSV/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Lignes à importer" })).not.toBeInTheDocument();
  });

  it("bloque l'enregistrement tant qu'une ligne est invalide", async () => {
    const { container } = renderPage();
    const user = await upload(
      container,
      csvFile("Email Address,First Name\npas-une-adresse,Ada\nalan@example.com,Alan\n"),
    );
    const table = await screen.findByRole("table", { name: "Lignes à importer" });
    expect(within(table).getByText("Adresse e-mail invalide.")).toBeInTheDocument();
    expect(within(table).getAllByText("Invalide")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(
      await screen.findByText(/1 ligne bloque l'import \(invalide ou en double\) : corrigez-la/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog", { name: "Confirmer l'import" })).not.toBeInTheDocument();

    // Ignorer la ligne la sort de l'import : plus rien ne bloque.
    const [ignorer] = within(table).getAllByRole("button", { name: "Ignorer" });
    await user.click(ignorer);
    expect(within(table).getByText("Ignorée")).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "Réintégrer" })).toBeInTheDocument();
  });

  it("affiche le poste reconnu, et tel qu'écrit celui du fichier qui ne l'est pas", async () => {
    perms.add("eticmembers.org.read");
    perms.add("eticmembers.org.manage");
    const { container } = renderPage();
    await upload(
      container,
      csvFile(
        "Email Address,First Name,Last Name,Poste\n" +
          "ada@example.com,Ada,Lovelace,Trésorier\n" +
          "alan@example.com,Alan,Turing,Astronaute\n",
      ),
    );
    const table = await screen.findByRole("table", { name: "Lignes à importer" });

    const menus = within(table).getAllByRole("combobox", { name: "Poste d'affectation" });
    const shown = menus.map((menu) => menu.querySelector("[data-slot=select-value]")?.textContent);
    expect(shown).toEqual(["Trésorier", "« Astronaute »"]);
  });

  it("explique une colonne par une icône « i » à côté de son titre, pas par un soulignement", async () => {
    perms.add("eticmembers.org.read");
    perms.add("eticmembers.org.manage");
    const { container } = renderPage();
    const user = await upload(container, csvFile(CSV));
    const table = await screen.findByRole("table", { name: "Lignes à importer" });

    const entete = within(table).getByRole("columnheader", { name: /^Poste d'affectation/ });
    const aide = entete.querySelector<HTMLElement>("[data-slot=toggletip]")!;
    expect(aide.querySelector("svg")).toBeInTheDocument();
    expect(entete.querySelector(".decoration-dotted")).toBeNull();
    await user.click(aide);
    expect(await screen.findByText(/Crée un mandat sur l'année de mandat en cours/, { ignore: ".sr-only" })).toBeVisible();
  });

  it("attribue un poste à plusieurs lignes sélectionnées", async () => {
    perms.add("eticmembers.org.read");
    perms.add("eticmembers.org.manage");
    const { container } = renderPage();
    const user = await upload(container, csvFile(CSV));
    const table = await screen.findByRole("table", { name: "Lignes à importer" });

    await user.click(within(table).getByRole("checkbox", { name: "Sélectionner toutes les lignes affichées" }));
    const bar = await screen.findByRole("toolbar");
    await user.click(
      within(bar).getByRole("combobox", { name: "Poste à attribuer à la sélection" }),
    );
    // Les postes sont groupés par pôle, comme dans le menu de chaque ligne.
    const pole = await screen.findByRole("group", { name: "DSI" });
    await user.click(within(pole).getByRole("option", { name: "Développeur" }));
    await user.click(within(bar).getByRole("button", { name: "Attribuer à la sélection" }));

    const menus = within(table).getAllByRole("combobox", { name: "Poste d'affectation" });
    const shown = menus.map((menu) => menu.querySelector("[data-slot=select-value]")?.textContent);
    expect(shown).toEqual(["Développeur", "Développeur"]);
    // L'attribution vide la sélection.
    await waitFor(() => expect(screen.queryByRole("toolbar")).not.toBeInTheDocument());
  });
});
