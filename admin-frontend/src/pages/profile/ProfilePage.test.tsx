import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProfilePage } from "./ProfilePage";
import { ErreurApi } from "@etic-insa/auth";
import type { MeResponse } from "../../types/api";

const auth = vi.hoisted(() => ({
  me: null as MeResponse | null,
  permissions: new Set<string>(),
  refresh: vi.fn(),
  bumpPhotoVersion: vi.fn(),
}));
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    me: auth.me,
    hasPermission: (code: string) => auth.permissions.has(code),
    refresh: auth.refresh,
    photoVersion: 0,
    bumpPhotoVersion: auth.bumpPhotoVersion,
  }),
}));

const update = vi.hoisted(() => vi.fn());
vi.mock("../../api/me", () => ({ meApi: { update } }));
const deletePhoto = vi.hoisted(() => vi.fn());
vi.mock("../../api/files", () => ({ filesApi: { uploadPhoto: vi.fn(), deletePhoto } }));
// La photo se lit par une requête authentifiée, sans objet ici.
vi.mock("../../components/Avatar", () => ({ Avatar: () => null, AVATAR_SIZE: 64 }));

const PERSON = {
  member_id: "11111111-1111-1111-1111-111111111111",
  email: "ada@etic-insa.com",
  account_type: "person",
  status: "active",
  is_superadmin: false,
  groups: ["bureau"],
  permissions: ["eticmembers.profile.read", "eticmembers.profile.update"],
  profile: {
    first_name: "Ada",
    last_name: "Lovelace",
    gender: "female",
    phone: "+33612345678",
    birth_date: null,
    notes: null,
    profile_picture_url: "photo.webp",
  },
} as unknown as MeResponse;

function renderPage(me: MeResponse | null = PERSON) {
  auth.me = me;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // Routeur « data » : la page retient la navigation tant qu'une saisie n'est pas enregistrée
  // (`useBlocker`), qui n'existe pas avec un <MemoryRouter> ordinaire.
  const router = createMemoryRouter([
    { path: "/profile", element: <ProfilePage /> },
    { path: "/members", element: <p>Liste des membres</p> },
  ], { initialEntries: ["/profile"] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  auth.permissions = new Set(["eticmembers.profile.update"]);
  auth.refresh.mockReset().mockResolvedValue(undefined);
  update.mockReset();
  deletePhoto.mockReset();
});

afterEach(() => cleanup());

describe("ProfilePage", () => {
  it("affiche l'identité, les groupes et les permissions", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Ada Lovelace" })).toBeInTheDocument();
    expect(screen.getByText(/ada@etic-insa\.com · Personne/)).toBeInTheDocument();
    expect(screen.getByText("Actif")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Mes groupes" })).getByText("bureau")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Civilité" })).toHaveTextContent("Mme");
    expect(screen.getByRole("searchbox", { name: /^Téléphone/ })).toBeInTheDocument();
  });

  it("enregistre la civilité, puis dit « Enregistré »", async () => {
    const user = userEvent.setup();
    update.mockResolvedValue({});
    // Ce que fait le vrai `refresh` : relire `me`, qui porte désormais la valeur enregistrée.
    auth.refresh.mockImplementation(async () => {
      auth.me = { ...PERSON, profile: { ...PERSON.profile!, gender: "male" } };
    });
    renderPage();
    // Un seul « Enregistrer » pour toute la page.
    const enregistrer = screen.getByRole("button", { name: "Enregistrer" });
    // Désactivé mais focalisable (`SaveBar` de la bibliothèque) : `aria-disabled`.
    expect(enregistrer).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("combobox", { name: "Civilité" }));
    await user.click(await screen.findByRole("option", { name: "M" }));
    await user.click(enregistrer);

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ gender: "male", phone: "+33612345678" }),
    );
    expect(await screen.findByText("Enregistré")).toBeInTheDocument();
  });

  it("n'enregistre pas un numéro incomplet", async () => {
    const user = userEvent.setup();
    renderPage();
    const phone = screen.getByRole("searchbox", { name: /^Téléphone/ });
    await user.clear(phone);
    await user.type(phone, "06 12");
    expect(screen.getByRole("button", { name: "Enregistrer" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("enregistre informations et notes d'un seul geste, seulement ce qui a changé", async () => {
    const user = userEvent.setup();
    update.mockResolvedValue({});
    renderPage();
    await user.type(screen.getByRole("textbox", { name: "Notes" }), "Une note");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ notes: "Une note" }));

    update.mockClear();
    await user.click(screen.getByRole("combobox", { name: "Civilité" }));
    await user.click(await screen.findByRole("option", { name: "M" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        gender: "male",
        phone: "+33612345678",
        notes: "Une note",
      }),
    );
  });

  it("Annuler remet chaque champ à sa valeur enregistrée", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.queryByRole("button", { name: "Annuler" })).not.toBeInTheDocument();
    const notes = screen.getByRole("textbox", { name: "Notes" });
    await user.type(notes, "Brouillon");
    await user.click(screen.getByRole("combobox", { name: "Civilité" }));
    await user.click(await screen.findByRole("option", { name: "M" }));

    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(notes).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Civilité" })).toHaveTextContent("Mme");
    expect(screen.queryByRole("button", { name: "Annuler" })).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("demande confirmation avant de quitter la page avec une saisie non enregistrée", async () => {
    const user = userEvent.setup();
    const router = renderPage();
    await user.type(screen.getByRole("textbox", { name: "Notes" }), "Brouillon");

    await router.navigate("/members");
    const dialogue = await screen.findByRole("alertdialog");
    expect(dialogue).toHaveTextContent(/ne sont pas enregistrées/);
    expect(router.state.location.pathname).toBe("/profile");
  });

  it("affiche le refus du serveur", async () => {
    const user = userEvent.setup();
    update.mockRejectedValue(new ErreurApi(422, "validation_error", "Notes trop longues", null));
    renderPage();
    const notes = screen.getByRole("textbox", { name: "Notes" });
    await user.type(notes, "Une note");
    expect(notes).toHaveAccessibleDescription(/8\/800 caractères/);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ notes: "Une note" }));
    expect(await screen.findByText("Notes trop longues")).toBeInTheDocument();
  });

  it("supprime la photo après confirmation", async () => {
    const user = userEvent.setup();
    deletePhoto.mockResolvedValue({});
    renderPage();
    await user.click(screen.getByRole("button", { name: "Supprimer ma photo de profil" }));
    const dialogue = await screen.findByRole("alertdialog", { name: "Supprimer la photo" });
    await user.click(within(dialogue).getByRole("button", { name: "Confirmer" }));
    await waitFor(() => expect(deletePhoto).toHaveBeenCalledWith(PERSON.member_id));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(auth.bumpPhotoVersion).toHaveBeenCalled();
  });

  it("sans droit de modification : lecture seule", () => {
    auth.permissions = new Set();
    renderPage({ ...PERSON, profile: { ...PERSON.profile!, notes: "Note de l'admin" } });
    expect(screen.queryByRole("button", { name: "Enregistrer" })).not.toBeInTheDocument();
    expect(
      screen.getByText("Vous n'avez pas la permission de modifier votre profil."),
    ).toBeInTheDocument();
    expect(screen.getByText("Note de l'admin")).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: /^Téléphone/ })).toBeDisabled();
  });

  it("profil illisible : seules les sections de droits restent", () => {
    renderPage({ ...PERSON, profile: null });
    expect(screen.getByText("Informations personnelles non consultables")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Notes" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Permissions effectives" })).toBeInTheDocument();
  });

  it("compte fonctionnel : son rôle, pas d'informations personnelles", () => {
    renderPage({
      ...PERSON,
      account_type: "functional",
      profile: { ...PERSON.profile!, role: "Trésorerie" },
    } as MeResponse);
    expect(screen.getByText("Rôle : Trésorerie")).toBeInTheDocument();
    expect(
      screen.getByText("Un compte fonctionnel n'a pas d'informations personnelles."),
    ).toBeInTheDocument();
  });
});
