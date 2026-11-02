import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationsListPage } from "./ApplicationsListPage";
import { applicationsApi } from "../../api/applications";
import { ErreurApi } from "@etic-insa/auth";
import type { Application } from "../../types/api";

let canManageAccess = true;
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => canManageAccess }),
}));
vi.mock("../../api/applications", () => ({
  applicationsApi: {
    list: vi.fn(),
    create: vi.fn(),
  },
}));

const BASE: Application = {
  id: "11111111-1111-1111-1111-111111111111",
  code: "eticdocs",
  name: "ETIC Docs",
  description: null,
  base_url: null,
  is_active: true,
  sso_enabled: true,
  redirect_uris: [],
  previous_secret_expires_at: null,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
};
const FUTURE = new Date(Date.now() + 3600_000).toISOString();
const OVERLAPPING: Application = {
  ...BASE,
  id: "22222222-2222-2222-2222-222222222222",
  code: "rotated",
  name: "Appli en rotation",
  previous_secret_expires_at: FUTURE,
};
const EXPIRED: Application = {
  ...BASE,
  id: "33333333-3333-3333-3333-333333333333",
  code: "expired",
  name: "Chevauchement échu",
  previous_secret_expires_at: "2020-01-01T00:00:00Z",
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    <MemoryRouter initialEntries={["/applications"]}>
      <Routes>
        <Route path="/applications" element={<ApplicationsListPage />} />
        <Route path="/applications/:id" element={<DetailStub />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  );
}

function DetailStub() {
  const { id } = useParams();
  return <p>Fiche {id}</p>;
}

const rowOf = async (name: string) => (await screen.findByText(name)).closest("tr") as HTMLElement;

beforeEach(() => {
  canManageAccess = true;
  vi.mocked(applicationsApi.list)
    .mockReset()
    .mockResolvedValue({ items: [BASE, OVERLAPPING, EXPIRED] });
});

afterEach(() => cleanup());

describe("ApplicationsListPage — ancien secret encore accepté", () => {
  it("ne signale l'ancien secret que si son échéance est à venir", async () => {
    renderPage();
    const overlapping = await rowOf("Appli en rotation");
    // L'explication est lue à la suite du badge, dans l'élément focalisable qui le porte.
    expect(
      within(overlapping).getByText("Ancien secret").closest('[data-slot="explained-badge"]'),
    ).toHaveTextContent(
      /^Ancien secret : Ancien secret accepté jusqu'au .* : l'invalider depuis la fiche$/,
    );

    for (const name of ["ETIC Docs", "Chevauchement échu"]) {
      expect(within(await rowOf(name)).queryByText("Ancien secret")).not.toBeInTheDocument();
    }
  });
});

describe("ApplicationsListPage — fiche de l'application", () => {
  it("ouvre la fiche au clic sur une ligne", async () => {
    renderPage();
    fireEvent.click(await rowOf("ETIC Docs"));
    expect(await screen.findByText(`Fiche ${BASE.id}`)).toBeInTheDocument();
  });

  it("déclare sans SSO, invite à configurer depuis la fiche, puis y mène", async () => {
    vi.mocked(applicationsApi.create).mockResolvedValue({
      ...BASE,
      id: "44444444-4444-4444-4444-444444444444",
      code: "cave",
      name: "Cave",
      sso_enabled: false,
      secret: "s3cr3t",
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Déclarer une application/ }));
    const form = screen.getByRole("dialog", { name: "Déclarer une application" });
    expect(within(form).queryByLabelText(/SSO/)).not.toBeInTheDocument();
    expect(form).toHaveTextContent(/configurez sa connexion SSO et ses droits depuis sa fiche/);

    fireEvent.change(within(form).getByLabelText(/Code/), { target: { value: "cave" } });
    fireEvent.change(within(form).getByLabelText(/Nom affiché/), { target: { value: "Cave" } });
    fireEvent.click(within(form).getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(applicationsApi.create).toHaveBeenCalled());
    expect(vi.mocked(applicationsApi.create).mock.calls[0][0]).toEqual({
      code: "cave",
      name: "Cave",
      description: "",
      base_url: "",
      sso_enabled: false,
    });
    const secretDialog = await screen.findByRole("dialog", { name: "Application déclarée" });
    // Le bouton de pied porte sa conséquence : il ferme sans redemander.
    fireEvent.click(within(secretDialog).getByRole("button", { name: "Fermer sans copier" }));
    expect(await screen.findByText("Fiche 44444444-4444-4444-4444-444444444444")).toBeInTheDocument();
  });
});

describe("ApplicationsListPage — lignes", () => {
  it("n'offre aucune action de ligne : tout se fait depuis la fiche", async () => {
    vi.mocked(applicationsApi.list).mockResolvedValue({
      items: [BASE, OVERLAPPING, { ...EXPIRED, is_active: false }],
    });
    renderPage();
    for (const name of ["ETIC Docs", "Appli en rotation", "Chevauchement échu"]) {
      expect(within(await rowOf(name)).queryAllByRole("button")).toHaveLength(0);
    }
  });

  it("signale un SSO activé sans URL de retour", async () => {
    vi.mocked(applicationsApi.list).mockResolvedValue({
      items: [BASE, { ...OVERLAPPING, redirect_uris: ["https://x.etic-insa.com/cb"] }],
    });
    renderPage();
    const incomplete = within(await rowOf("ETIC Docs")).getByText("Incomplet");
    expect(incomplete.closest('[data-slot="explained-badge"]')).toHaveTextContent(
      /Aucune URL de retour/,
    );
    expect(within(await rowOf("Appli en rotation")).getByText("Activé")).toBeInTheDocument();
  });

  it("explique un badge d'état dans une bulle", async () => {
    const user = userEvent.setup();
    renderPage();
    const incomplete = within(await rowOf("ETIC Docs")).getByText("Incomplet");
    await user.hover(incomplete);
    // La bulle d'`ExplainedBadge` est un `Toggletip`, sans rôle `tooltip`.
    await waitFor(() =>
      expect(document.querySelector('[data-slot="toggletip-content"]')).toHaveTextContent(
        "Aucune URL de retour : toute connexion SSO est refusée",
      ),
    );
  });

  it("donne un lien vers la fiche dans la colonne du nom", async () => {
    renderPage();
    expect(await screen.findByRole("link", { name: "ETIC Docs" })).toHaveAttribute(
      "href",
      `/applications/${BASE.id}`,
    );
  });

  it("dit qu'aucune application n'est déclarée", async () => {
    vi.mocked(applicationsApi.list).mockResolvedValue({ items: [] });
    renderPage();
    expect(await screen.findByText("Aucune application déclarée.")).toBeInTheDocument();
  });

  it("affiche l'échec du chargement", async () => {
    vi.mocked(applicationsApi.list).mockRejectedValue(
      new ErreurApi(500, "internal", "Erreur serveur", null),
    );
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Erreur serveur");
  });
});

describe("ApplicationsListPage — droits", () => {
  it("refuse la page sans la permission de gérer les accès", async () => {
    canManageAccess = false;
    renderPage();
    expect(await screen.findByText(/permission/i)).toBeInTheDocument();
    expect(applicationsApi.list).not.toHaveBeenCalled();
  });
});
