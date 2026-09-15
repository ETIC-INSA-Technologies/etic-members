import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationDetailPage } from "./ApplicationDetailPage";
import { applicationsApi } from "../../api/applications";
import { permissionsApi } from "../../api/permissions";
import { ApiError } from "../../api/client";
import type { Application, ApplicationPermissionsResponse, Permission } from "../../types/api";

const auth = vi.hoisted(() => ({ permissions: new Set<string>() }));

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: (code: string) => auth.permissions.has(code) }),
}));
vi.mock("../../api/applications", () => ({
  applicationsApi: {
    list: vi.fn(),
    get: vi.fn(),
    update: vi.fn(),
    permissions: vi.fn(),
    attachPermission: vi.fn(),
    detachPermission: vi.fn(),
    setActive: vi.fn(),
    rotateSecret: vi.fn(),
    revokePreviousSecret: vi.fn(),
    remove: vi.fn(),
  },
}));
vi.mock("../../api/permissions", () => ({
  permissionsApi: { list: vi.fn(), prefixes: vi.fn() },
}));

const APP: Application = {
  id: "11111111-1111-1111-1111-111111111111",
  code: "eticdocs",
  name: "ETIC Docs",
  description: null,
  base_url: "https://docs.etic-insa.com",
  is_active: true,
  sso_enabled: false,
  redirect_uris: [],
  previous_secret_expires_at: null,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
};

const item = (code: string, is_system = false) => ({ code, name: code, description: null, is_system });

const PERMISSIONS: ApplicationPermissionsResponse = {
  items: [item("eticmembers.directory.read", true), item("eticmembers.members.read")],
  own: [item("eticdocs.manage"), item("eticdocs.read")],
};

const catalogEntry = (code: string, is_system = false): Permission => ({
  id: code,
  code,
  name: code,
  description: null,
  scope: null,
  is_system,
  is_core: false,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
});

const CATALOG: Permission[] = [
  catalogEntry("*", true),
  catalogEntry("eticdocs.read"),
  catalogEntry("eticmembers.authz.read", true),
  catalogEntry("eticmembers.directory.contact", true),
  catalogEntry("eticmembers.directory.read", true),
  catalogEntry("eticmembers.members.read"),
  catalogEntry("eticmembers.groups.read"),
];

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={[`/applications/${APP.id}`]}>
      <Routes>
        <Route path="/applications/:id" element={<ApplicationDetailPage />} />
        <Route path="/applications" element={<p>Liste des applications</p>} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

/** A picker box is named by its code, followed by the critical lock's label when it has one. */
const codeName = (code: string) => (name: string) =>
  name.startsWith(code) && !/[a-z0-9_.]/.test(name.charAt(code.length));

const card = async (title: string | RegExp) =>
  (await screen.findByRole("heading", { name: title })).closest(".card") as HTMLElement;

beforeEach(() => {
  auth.permissions = new Set(["eticmembers.access.manage", "eticmembers.critical.manage"]);
  vi.mocked(applicationsApi.list).mockReset().mockResolvedValue({ items: [APP] });
  vi.mocked(applicationsApi.get).mockReset().mockResolvedValue(APP);
  vi.mocked(applicationsApi.update).mockReset().mockResolvedValue(APP);
  vi.mocked(applicationsApi.permissions).mockReset().mockResolvedValue(PERMISSIONS);
  vi.mocked(applicationsApi.attachPermission).mockReset().mockResolvedValue({
    application_id: APP.id,
    permission_code: "",
    assigned: true,
    removed: null,
  });
  vi.mocked(applicationsApi.detachPermission).mockReset().mockResolvedValue({
    application_id: APP.id,
    permission_code: "",
    assigned: null,
    removed: true,
  });
  vi.mocked(permissionsApi.list).mockReset().mockResolvedValue({
    items: CATALOG,
    total: CATALOG.length,
    limit: 200,
    offset: 0,
  });
  vi.mocked(applicationsApi.setActive).mockReset().mockResolvedValue({ ...APP, is_active: false });
  vi.mocked(applicationsApi.rotateSecret)
    .mockReset()
    .mockResolvedValue({ ...APP, secret: "s3cr3t-nouveau" });
  vi.mocked(permissionsApi.prefixes).mockReset().mockResolvedValue({ items: ["eticdocs", "eticmembers"] });
});

afterEach(() => cleanup());

describe("ApplicationDetailPage — droits", () => {
  it("sépare les droits rattachés des droits acquis par le préfixe", async () => {
    renderPage();
    const attached = await card("Droits rattachés");
    await within(attached).findByText("eticmembers.directory.read");
    expect(attached).toHaveTextContent("eticmembers.members.read");
    expect(attached).not.toHaveTextContent("eticdocs.read");

    const own = await card(/Droits propres/);
    expect(own).toHaveTextContent("eticdocs.manage");
    expect(own).toHaveTextContent("eticdocs.read");
    expect(within(own).queryByRole("button")).not.toBeInTheDocument();
  });

  it("confirme avant de retirer un droit rattaché", async () => {
    renderPage();
    const attached = await card("Droits rattachés");
    fireEvent.click(await within(attached).findByRole("button", { name: "Retirer eticmembers.members.read" }));
    expect(applicationsApi.detachPermission).not.toHaveBeenCalled();

    const confirm = screen.getByRole("dialog", { name: "Retirer le droit" });
    expect(confirm).toHaveTextContent(/403/);
    fireEvent.click(within(confirm).getByRole("button", { name: "Retirer" }));

    await waitFor(() =>
      expect(applicationsApi.detachPermission).toHaveBeenCalledWith(APP.id, "eticmembers.members.read"),
    );
    // Relue après coup : la fiche montre l'état du serveur.
    await waitFor(() => expect(applicationsApi.permissions).toHaveBeenCalledTimes(2));
  });

  it("verrouille les droits critiques sans critical.manage", async () => {
    auth.permissions = new Set(["eticmembers.access.manage"]);
    renderPage();
    const attached = await card("Droits rattachés");
    expect(
      await within(attached).findByRole("button", { name: "Retirer eticmembers.directory.read" }),
    ).toBeDisabled();
    expect(within(attached).getByRole("button", { name: "Retirer eticmembers.members.read" })).toBeEnabled();

    fireEvent.click(within(attached).getByRole("button", { name: "Gérer les droits" }));
    const modal = screen.getByRole("dialog", { name: "Droits de l'application" });
    expect(await within(modal).findByRole("checkbox", { name: codeName("eticmembers.authz.read") })).toBeDisabled();
    expect(within(modal).getByRole("checkbox", { name: codeName("eticmembers.groups.read") })).toBeEnabled();
  });

  it("n'offre ni le joker ni le préfixe propre, et applique la différence", async () => {
    renderPage();
    const attached = await card("Droits rattachés");
    const manage = within(attached).getByRole("button", { name: "Gérer les droits" });
    await waitFor(() => expect(manage).toBeEnabled());
    fireEvent.click(manage);

    const modal = screen.getByRole("dialog", { name: "Droits de l'application" });
    const readBox = await within(modal).findByRole("checkbox", { name: codeName("eticmembers.directory.read") });
    expect(readBox).toBeChecked();
    expect(within(modal).queryByRole("checkbox", { name: codeName("*") })).not.toBeInTheDocument();
    expect(within(modal).queryByRole("checkbox", { name: codeName("eticdocs.read") })).not.toBeInTheDocument();

    fireEvent.click(within(modal).getByRole("checkbox", { name: codeName("eticmembers.authz.read") }));
    fireEvent.click(within(modal).getByRole("checkbox", { name: codeName("eticmembers.members.read") }));
    fireEvent.click(within(modal).getByRole("button", { name: "Enregistrer" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Droits de l'application" })).not.toBeInTheDocument(),
    );
    expect(vi.mocked(applicationsApi.attachPermission).mock.calls).toEqual([
      [APP.id, "eticmembers.authz.read"],
    ]);
    expect(vi.mocked(applicationsApi.detachPermission).mock.calls).toEqual([
      [APP.id, "eticmembers.members.read"],
    ]);
  });
});

describe("ApplicationDetailPage — SSO", () => {
  it("active le SSO et enregistre les URLs de retour depuis la fiche", async () => {
    renderPage();
    const sso = await card("Connexion SSO");
    expect(sso).toHaveTextContent("Désactivé");
    expect(sso).not.toHaveTextContent("ETIC_MEMBERS_AUTHORIZE_URL");

    fireEvent.click(within(sso).getByRole("button", { name: "Configurer le SSO" }));
    const modal = screen.getByRole("dialog", { name: "Connexion SSO" });
    fireEvent.click(within(modal).getByLabelText(/Autoriser la connexion des membres/));
    fireEvent.change(within(modal).getByLabelText(/URLs de retour SSO/), {
      target: { value: "https://docs.etic-insa.com/auth/callback\n\n" },
    });
    fireEvent.click(within(modal).getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(applicationsApi.update).toHaveBeenCalled());
    expect(vi.mocked(applicationsApi.update).mock.calls[0].slice(0, 2)).toEqual([
      APP.id,
      { sso_enabled: true, redirect_uris: ["https://docs.etic-insa.com/auth/callback"] },
    ]);
  });

  it("prévient qu'un SSO activé sans URL de retour refuse toute connexion", async () => {
    vi.mocked(applicationsApi.get).mockResolvedValue({ ...APP, sso_enabled: true, redirect_uris: [] });
    renderPage();
    const sso = await card("Connexion SSO");
    expect(await within(sso).findByText(/Aucune URL de retour déclarée/)).toBeInTheDocument();

    fireEvent.click(within(sso).getByRole("button", { name: "Configurer le SSO" }));
    const modal = screen.getByRole("dialog", { name: "Connexion SSO" });
    expect(modal).toHaveTextContent(/Sans URL de retour, toute connexion SSO sera refusée/);
  });

  it("donne l'URL d'autorisation à copier quand le SSO est activé", async () => {
    vi.mocked(applicationsApi.get).mockResolvedValue({
      ...APP,
      sso_enabled: true,
      redirect_uris: ["https://docs.etic-insa.com/auth/callback"],
    });
    renderPage();
    const sso = await card("Connexion SSO");
    await within(sso).findByText("Activé");
    expect(sso).toHaveTextContent("https://docs.etic-insa.com/auth/callback");
    expect(sso).toHaveTextContent(/\/api\/v1\/auth\/sso\/authorize/);
    expect(within(sso).getByRole("button", { name: "Copier l'URL d'autorisation" })).toBeInTheDocument();
  });
});

describe("ApplicationDetailPage — accès à l'API", () => {
  it("confirme avant de révoquer l'application", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Révoquer" }));
    expect(applicationsApi.setActive).not.toHaveBeenCalled();

    const confirm = screen.getByRole("dialog", { name: "Révoquer l'application" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Révoquer" }));
    await waitFor(() => expect(applicationsApi.setActive).toHaveBeenCalledWith(APP.id, false));
  });

  it("signale une application révoquée et n'y permet pas de régénérer le secret", async () => {
    vi.mocked(applicationsApi.get).mockResolvedValue({ ...APP, is_active: false });
    renderPage();
    expect(await screen.findByText(/Application révoquée : elle ne peut plus appeler l'API/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réactiver" })).toBeEnabled();
    const secret = await card("Secret d'application");
    expect(within(secret).getByRole("button", { name: "Régénérer le secret" })).toBeDisabled();
    expect(secret).toHaveTextContent("Aucun secret n'est accepté tant que l'application est révoquée.");
    expect(secret).not.toHaveTextContent("seul le secret actuel est accepté");
  });

  it("supprime définitivement depuis la fiche, puis revient à la liste", async () => {
    vi.mocked(applicationsApi.remove).mockReset().mockResolvedValue(undefined);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Plus d'actions" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Supprimer définitivement cette application" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Supprimer l'application" });
    expect(await within(dialog).findByText(/eticdocs\.manage, eticdocs\.read/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Ses 2 droits rattachés lui sont retirés.");
    const confirm = within(dialog).getByRole("button", { name: "Supprimer définitivement" });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);

    await waitFor(() => expect(applicationsApi.remove).toHaveBeenCalledWith(APP.id));
    expect(await screen.findByText("Liste des applications")).toBeInTheDocument();
  });

  it("ne laisse pas confirmer la suppression tant que les permissions emportées sont inconnues", async () => {
    vi.mocked(applicationsApi.permissions).mockRejectedValue(
      new ApiError(500, "internal_error", "Erreur serveur", null),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Plus d'actions" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Supprimer définitivement cette application" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Supprimer l'application" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Erreur serveur");
    expect(within(dialog).getByRole("button", { name: "Supprimer définitivement" })).toBeDisabled();
  });

  it("affiche l'échec d'une réactivation, qui n'a pas de confirmation", async () => {
    vi.mocked(applicationsApi.get).mockResolvedValue({ ...APP, is_active: false });
    vi.mocked(applicationsApi.setActive).mockRejectedValue(
      new ApiError(403, "forbidden", "Permission refusée", null),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Réactiver" }));
    await waitFor(() => expect(applicationsApi.setActive).toHaveBeenCalledWith(APP.id, true));
    expect(await card("Informations")).toHaveTextContent("Permission refusée");
  });

  it("régénère le secret depuis la fiche et l'affiche une fois", async () => {
    renderPage();
    const secret = await card("Secret d'application");
    expect(secret).toHaveTextContent("seul le secret actuel est accepté");
    fireEvent.click(within(secret).getByRole("button", { name: "Régénérer le secret" }));
    const confirm = screen.getByRole("dialog", { name: "Régénérer le secret" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Régénérer" }));

    await waitFor(() => expect(applicationsApi.rotateSecret).toHaveBeenCalledWith(APP.id));
    expect(await screen.findAllByText(/s3cr3t-nouveau/)).not.toHaveLength(0);
  });

  it("dit que le secret actuel reste accepté, et ce que coupe une rotation en transition", async () => {
    renderPage();
    fireEvent.click(
      within(await card("Secret d'application")).getByRole("button", { name: "Régénérer le secret" }),
    );
    const confirm = screen.getByRole("dialog", { name: "Régénérer le secret" });
    expect(confirm).toHaveTextContent(/L'actuel restera accepté pendant la période de transition/);
    expect(confirm).not.toHaveTextContent(/cessera immédiatement/);
    cleanup();

    vi.mocked(applicationsApi.get).mockResolvedValue({
      ...APP,
      previous_secret_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    renderPage();
    const secret = await card("Secret d'application");
    await within(secret).findByText(/Accepté jusqu'au/);
    fireEvent.click(within(secret).getByRole("button", { name: "Régénérer le secret" }));
    expect(screen.getByRole("dialog", { name: "Régénérer le secret" })).toHaveTextContent(
      /l'ancien secret, encore accepté jusqu'au .*, cessera immédiatement/,
    );
  });

  it("propose d'invalider l'ancien secret tant qu'il est accepté", async () => {
    vi.mocked(applicationsApi.get).mockResolvedValue({
      ...APP,
      previous_secret_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    renderPage();
    const secret = await card("Secret d'application");
    await within(secret).findByText(/Accepté jusqu'au/);
    fireEvent.click(within(secret).getByRole("button", { name: "Invalider l'ancien secret" }));
    expect(screen.getByRole("dialog", { name: "Invalider l'ancien secret" })).toBeInTheDocument();
  });

  it("signale un catalogue de droits illisible au lieu d'un catalogue vide", async () => {
    vi.mocked(permissionsApi.list).mockRejectedValue(new Error("boom"));
    renderPage();
    const attached = await card("Droits rattachés");
    const manage = within(attached).getByRole("button", { name: "Gérer les droits" });
    await waitFor(() => expect(manage).toBeEnabled());
    fireEvent.click(manage);

    const modal = screen.getByRole("dialog", { name: "Droits de l'application" });
    await waitFor(() => expect(within(modal).queryByText("Chargement…")).not.toBeInTheDocument());
    expect(modal).not.toHaveTextContent("Aucun droit disponible.");
    expect(within(modal).queryAllByRole("checkbox")).toHaveLength(0);
  });
});
