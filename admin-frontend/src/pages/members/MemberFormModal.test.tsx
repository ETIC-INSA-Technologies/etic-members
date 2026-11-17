import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemberFormModal } from "./MemberFormModal";
import type { MemberDetail } from "../../types/api";

afterEach(cleanup);

const noop = vi.fn();
const resolved = () => vi.fn().mockResolvedValue(undefined);

const ADA = {
  id: "m1",
  email: "ada.lovelace@etic-insa.com",
  account_type: "person",
  status: "alumni",
  gender: null,
  first_name: "Ada",
  last_name: "Lovelace",
  phone: "+33612345678",
  birth_date: "1815-12-10",
  role: null,
  hubspot_id: null,
  slack_id: null,
  notes: null,
} as unknown as MemberDetail;

describe("MemberFormModal", () => {
  it("garde la saisie : Échap demande d'abandonner, sauf si tout est revenu à l'initial", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<MemberFormModal mode="edit" initial={ADA} onSubmit={resolved()} onClose={onClose} />);
    const prenom = screen.getByRole("searchbox", { name: "Prénom" });
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
    );
    await user.type(prenom, "x");
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Abandonner la saisie ?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
    await user.type(prenom, "{Backspace}");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("à la création, replie contact, intégrations et notes derrière « Plus de champs »", async () => {
    const user = userEvent.setup();
    render(<MemberFormModal mode="create" onSubmit={resolved()} onClose={noop} />);

    const more = screen.getByRole("button", { name: /Plus de champs/ });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Date de naissance")).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: /E-mail/ })).toBeInTheDocument();

    await user.click(more);
    expect(screen.getByLabelText("Date de naissance")).toBeInTheDocument();
  });

  it("à l'édition, montre toutes les sections et le statut en clair", () => {
    render(<MemberFormModal mode="edit" initial={ADA} onSubmit={resolved()} onClose={noop} />);
    expect(screen.queryByRole("button", { name: /Plus de champs/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Date de naissance")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Statut" })).toHaveTextContent("Alumni");
    // « Notes » est une section, titrée comme Contact et Intégrations ; la zone garde son nom
    // et son compteur.
    expect(screen.getByRole("group", { name: "Notes" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveAccessibleDescription(
      /\/800 caractères\./,
    );
  });

  it("complète le nom depuis l'adresse, envoie les valeurs (date en ISO) et se ferme", async () => {
    const user = userEvent.setup();
    const onSubmit = resolved();
    const onClose = vi.fn();
    render(<MemberFormModal mode="create" onSubmit={onSubmit} onClose={onClose} />);

    await user.type(screen.getByRole("searchbox", { name: /E-mail/ }), "grace.hopper@");
    expect(screen.getByRole("searchbox", { name: /E-mail/ })).toHaveValue("grace.hopper@etic-insa.com");
    expect(screen.getByRole("searchbox", { name: "Prénom" })).toHaveValue("Grace");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "grace.hopper@etic-insa.com",
        first_name: "Grace",
        last_name: "Hopper",
        account_type: "person",
        birth_date: null,
        phone: null,
      }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("garde la date de naissance au jour près à l'édition", async () => {
    const user = userEvent.setup();
    const onSubmit = resolved();
    render(<MemberFormModal mode="edit" initial={ADA} onSubmit={onSubmit} onClose={noop} />);

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ birth_date: "1815-12-10", phone: "+33612345678", status: "alumni" }),
    );
  });

  it("bloque l'envoi d'un numéro incomplet", async () => {
    const user = userEvent.setup();
    const onSubmit = resolved();
    render(<MemberFormModal mode="edit" initial={ADA} onSubmit={onSubmit} onClose={noop} />);
    // FormDialog met le curseur dans l'e-mail après l'ouverture : l'attendre, sans quoi il
    // pourrait quitter le téléphone en pleine saisie.
    await waitFor(() => expect(screen.getByRole("searchbox", { name: /E-mail/ })).toHaveFocus());

    const phone = screen.getByRole("searchbox", { name: /^Téléphone/ });
    await user.clear(phone);
    await user.type(phone, "06 12");
    await user.tab();
    // Le champ le dit une fois quitté, et le bouton d'envoi, verrouillé, aussi.
    expect(phone).toHaveAccessibleDescription(
      expect.stringContaining("Numéro de téléphone incomplet ou invalide."),
    );
    const save = screen.getByRole("button", { name: "Enregistrer" });
    expect(save).toHaveAccessibleDescription("Numéro de téléphone incomplet ou invalide.");

    await user.click(save);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("bloque l'envoi d'une adresse mal formée, et le dit une fois le champ quitté", async () => {
    const user = userEvent.setup();
    const onSubmit = resolved();
    render(<MemberFormModal mode="edit" initial={ADA} onSubmit={onSubmit} onClose={noop} />);
    const email = screen.getByRole("searchbox", { name: /E-mail/ });
    await waitFor(() => expect(email).toHaveFocus());

    await user.clear(email);
    await user.type(email, "ada lovelace");
    // Pendant la frappe, pas encore d'erreur sous le champ ; le bouton, lui, est verrouillé.
    expect(email).not.toHaveAccessibleDescription(expect.stringContaining("Adresse e-mail invalide."));
    const save = screen.getByRole("button", { name: "Enregistrer" });
    expect(save).toHaveAccessibleDescription("Adresse e-mail invalide.");

    await user.tab();
    expect(email).toHaveAccessibleDescription(expect.stringContaining("Adresse e-mail invalide."));
    await user.click(save);
    expect(onSubmit).not.toHaveBeenCalled();

    // Collée : tapé, le « @ » ajouterait d'abord le domaine d'ETIC.
    await user.clear(email);
    await user.paste("ada.lovelace@gmail.com");
    expect(save).not.toHaveAccessibleDescription("Adresse e-mail invalide.");
    await user.click(save);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ email: "ada.lovelace@gmail.com" }),
    );
  });

  it("affiche l'échec de l'enregistrement et reste ouvert", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <MemberFormModal
        mode="edit"
        initial={ADA}
        onSubmit={vi.fn().mockRejectedValue(new Error("Adresse déjà utilisée."))}
        onClose={onClose}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByText("Adresse déjà utilisée.")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
