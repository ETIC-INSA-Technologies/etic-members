import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "./SettingsPage";
import { settingsApi } from "../../api/settings";
import type { AppSettings } from "../../types/api";

vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock("../../api/settings", () => ({
  settingsApi: { get: vi.fn(), update: vi.fn() },
}));

const MB = 1024 * 1024;
const VALUES = {
  db_backup_max_count: 8,
  media_backup_max_count: 4,
  db_backup_cron: "0 3 * * 0",
  media_backup_cron: "0 3 * * 0",
  mandate_changeover: "04-01",
  mandate_start_year: 2010,
  max_photo_size_bytes: 5 * MB,
  max_membership_form_size_bytes: 5 * MB,
  max_request_body_bytes: 8 * MB,
};
// Les réglages valent leurs défauts : l'état dans lequel la page s'ouvre presque toujours.
const SETTINGS: AppSettings = { ...VALUES, defaults: { ...VALUES } };

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Routeur « data » : la page retient une navigation quand le formulaire est modifié
  // (`useBlocker`), qui n'existe pas avec un <MemoryRouter> ordinaire.
  const router = createMemoryRouter([{ path: "/", element: <SettingsPage /> }]);
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

// Les ↶ des champs ; un ↶ masqué (valeur à son défaut) est caché aux technologies d'assistance.
const resetLinks = () =>
  screen.queryAllByRole("button", { name: /^Rétablir la valeur par défaut/ });

beforeEach(() => {
  vi.mocked(settingsApi.get).mockResolvedValue(SETTINGS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SettingsPage", () => {
  it("garde la forme de la page pendant le chargement, annoncé une seule fois", async () => {
    vi.mocked(settingsApi.get).mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(await screen.findAllByText("Chargement…")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Paramètres" })).toBeInTheDocument();
    // Les trois sections, avec leurs vrais titres et libellés, sans aucun champ.
    // Le squelette est caché aux technologies d'assistance (`SkeletonZone`).
    // Par leur nom : le texte d'un titre contient aussi le résumé de sa section.
    const titres = screen.getAllByRole("heading", { level: 2, hidden: true });
    expect(titres).toHaveLength(3);
    titres.forEach((titre, i) =>
      expect(titre).toHaveAccessibleName(
        ["Sauvegardes", "Taille maximale des envois", "Mandat"][i],
      ),
    );
    expect(screen.getByText("Plafond global d'une requête")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("ne dit pas la valeur par défaut d'un champ qui la porte déjà", async () => {
    renderPage();
    await screen.findByLabelText("Copies conservées", { selector: "#db-max" });
    expect(resetLinks()).toHaveLength(0);
    // La valeur par défaut n'est dite que par l'infobulle du ↶ : aucune ligne « Défaut : … ».
    expect(screen.queryAllByText(/Défaut/)).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Rétablir toutes les valeurs par défaut" }),
    ).not.toBeInTheDocument();
  });

  it("propose de rétablir le défaut dès que la valeur s'en écarte, et le rétablit", async () => {
    renderPage();
    const field = await screen.findByLabelText("Copies conservées", { selector: "#db-max" });

    fireEvent.change(field, { target: { value: "12" } });
    const reset = await screen.findByRole("button", {
      name: "Rétablir la valeur par défaut (8) du champ Copies conservées",
    });
    // Le champ modifié seul : les cinq autres réglages restent muets.
    expect(resetLinks()).toHaveLength(1);

    fireEvent.click(reset);
    await waitFor(() => expect(field).toHaveValue("8"));
    expect(resetLinks()).toHaveLength(0);
  });

  it("replie les envois et le mandat à leur résumé, qui s'efface à l'ouverture", async () => {
    renderPage();
    const envois = "Photo 5 Mo · Bulletin 5 Mo · Requête 8 Mo";
    expect(await screen.findByText(envois)).toBeInTheDocument();
    expect(screen.getByText("Bascule le 1er avril · premier mandat 2010")).toBeInTheDocument();
    // Les sauvegardes s'ouvrent dépliées, leur description effacée ; les champs repliés sont
    // hors d'atteinte.
    expect(screen.getByRole("button", { name: "Sauvegardes" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(
      screen.queryByRole("textbox", { name: "Plafond global d'une requête" }),
    ).not.toBeInTheDocument();

    const section = screen.getByRole("button", { name: "Taille maximale des envois" });
    expect(section).toHaveAccessibleDescription(envois);
    fireEvent.click(section);
    expect(
      await screen.findByRole("textbox", { name: "Plafond global d'une requête" }),
    ).toBeVisible();
    // Le résumé se replie en fondu : resté dans la page, il n'est plus ni lu ni annoncé.
    expect(section).not.toHaveAccessibleDescription();
    expect(screen.getByText(envois).closest("[aria-hidden]")).not.toBeNull();
  });

  it("une section repliée sur une valeur refusée le dit à la place de son résumé", async () => {
    renderPage();
    const section = await screen.findByRole("button", { name: "Taille maximale des envois" });
    fireEvent.click(section);
    fireEvent.change(
      await screen.findByRole("textbox", { name: "Plafond global d'une requête" }),
      { target: { value: "abc" } },
    );
    expect(section).not.toHaveAccessibleDescription();

    fireEvent.click(section);
    await waitFor(() =>
      expect(section).toHaveAccessibleDescription("Une valeur est à corriger."),
    );
  });

  it("« Tout déplier » ouvre les trois sections, « Tout replier » les referme", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByLabelText("Copies conservées", { selector: "#db-max" });
    await user.click(screen.getByRole("button", { name: "Tout déplier" }));
    for (const nom of ["Sauvegardes", "Taille maximale des envois", "Mandat"]) {
      expect(screen.getByRole("button", { name: nom }), nom).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    }
    await user.click(screen.getByRole("button", { name: "Tout replier" }));
    for (const nom of ["Sauvegardes", "Taille maximale des envois", "Mandat"]) {
      expect(screen.getByRole("button", { name: nom })).toHaveAttribute("aria-expanded", "false");
    }
  });

  it("garde le retour au défaut sous une valeur refusée, avec l'erreur", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Taille maximale des envois" }));
    // Par son rôle : le ↶ du champ cite aussi son libellé.
    const body = await screen.findByRole("textbox", { name: "Plafond global d'une requête" });

    // Sous le plafond par fichier (5 Mo) : la règle ne s'énonce qu'ici, quand on l'enfreint.
    fireEvent.change(body, { target: { value: "3" } });
    expect(
      await screen.findByText("Doit être supérieur ou égal au plus grand plafond par fichier."),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Rétablir la valeur par défaut (8 Mo) du champ Plafond global d'une requête",
      }),
    );
    await waitFor(() => expect(body).toHaveValue("8"));
    expect(
      screen.queryByText("Doit être supérieur ou égal au plus grand plafond par fichier."),
    ).not.toBeInTheDocument();
  });

  it("rétablit le jour et le mois de la date de changement de mandat", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Mandat" }));
    const month = await screen.findByRole("combobox", { name: "Mois" });

    await user.click(month);
    await user.click(await screen.findByRole("option", { name: "juin" }));
    await waitFor(() => expect(month).toHaveTextContent("juin"));
    await user.click(
      await screen.findByRole("button", {
        name: "Rétablir la valeur par défaut (1er avril) du champ Date de changement de mandat",
      }),
    );

    await waitFor(() => expect(month).toHaveTextContent("avril"));
    expect(screen.getByLabelText("Jour")).toHaveValue("1");
    expect(screen.getByLabelText("Jour")).toHaveFocus();
  });

  it("« Annuler » revient aux valeurs enregistrées, saisie refusée comprise", async () => {
    const user = userEvent.setup();
    renderPage();
    const copies = await screen.findByLabelText("Copies conservées", { selector: "#db-max" });
    await user.click(screen.getByRole("button", { name: "Taille maximale des envois" }));
    const body = screen.getByRole("textbox", { name: "Plafond global d'une requête" });

    await user.clear(copies);
    await user.type(copies, "12");
    await user.clear(body);
    await user.type(body, "abc");
    await user.click(screen.getByRole("button", { name: "Annuler" }));

    expect(copies).toHaveValue("8");
    expect(body).toHaveValue("8");
    expect(screen.queryByRole("button", { name: "Annuler" })).not.toBeInTheDocument();
  });

  it("le ↶ général remet les défauts quand l'enregistré s'en écarte, sans rien enregistrer", async () => {
    const user = userEvent.setup();
    vi.mocked(settingsApi.get).mockResolvedValue({
      ...SETTINGS,
      db_backup_max_count: 12,
      db_backup_cron: "0 3 * * *",
    });
    renderPage();
    const copies = await screen.findByLabelText("Copies conservées", { selector: "#db-max" });
    expect(copies).toHaveValue("12");

    await user.click(
      screen.getByRole("button", { name: "Rétablir toutes les valeurs par défaut" }),
    );

    expect(copies).toHaveValue("8");
    // Plus rien à rétablir : le ↶ général et ceux des champs se masquent ; « Annuler » revient
    // à l'enregistré.
    expect(
      screen.queryByRole("button", { name: "Rétablir toutes les valeurs par défaut" }),
    ).not.toBeInTheDocument();
    expect(resetLinks()).toHaveLength(0);
    expect(settingsApi.update).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(copies).toHaveValue("12");
  });
});
