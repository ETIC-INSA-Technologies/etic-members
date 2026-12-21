import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileCompletionDialog } from "./ProfileCompletionDialog";
import { clearProfilePromptDismissal, isProfilePromptDismissed } from "../utils/profileCompletion";
import type { MeResponse } from "../types/api";

const auth = vi.hoisted(() => ({ me: null as MeResponse | null }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ me: auth.me, refresh: vi.fn(), logout: vi.fn() }),
}));

const { update, updateAs } = vi.hoisted(() => ({ update: vi.fn(), updateAs: vi.fn() }));
vi.mock("../api/me", () => ({ meApi: { update, updateAs } }));

const PERSON = {
  member_id: "11111111-1111-1111-1111-111111111111",
  account_type: "person",
  is_superadmin: false,
  profile: { gender: null, first_name: "Dev", last_name: null, phone: null, birth_date: null },
} as unknown as MeResponse;

const COMPLETE = {
  ...PERSON,
  profile: {
    gender: "female",
    first_name: "Ada",
    last_name: "Lovelace",
    phone: "+33612345678",
    birth_date: "2001-05-04",
  },
} as unknown as MeResponse;

const FUNCTIONAL = {
  member_id: "22222222-2222-2222-2222-222222222222",
  account_type: "functional",
  is_superadmin: false,
  profile: { role: null },
} as unknown as MeResponse;

function renderDialog(me: MeResponse) {
  auth.me = me;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProfileCompletionDialog onContinue={vi.fn()} />
    </QueryClientProvider>,
  );
}

/** Base UI place le focus initial du dialogue après l'ouverture : taper avant, c'est risquer
 *  de se le faire prendre en pleine saisie (tests instables sous charge). */
async function initialFocus() {
  await waitFor(() =>
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
  );
}

afterEach(() => {
  cleanup();
  auth.me = null;
  update.mockReset();
});

describe("ProfileCompletionDialog", () => {
  it("« Plus tard » ferme sans confirmation, même après une saisie", async () => {
    const user = userEvent.setup();
    const onContinue = vi.fn();
    auth.me = COMPLETE;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ProfileCompletionDialog onContinue={onContinue} />
      </QueryClientProvider>,
    );
    await initialFocus();
    const prenom = screen.getByRole("searchbox", { name: /^Prénom/ });
    await user.type(prenom, "x");
    await user.click(screen.getByRole("button", { name: "Plus tard" }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    clearProfilePromptDismissal();
  });

  it("complète un autre compte avec son jeton, sans toucher au compte actif", async () => {
    const user = userEvent.setup();
    const onContinue = vi.fn();
    auth.me = COMPLETE;
    updateAs.mockResolvedValue({});
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProfileCompletionDialog
          account={{ me: { ...FUNCTIONAL, email: "si@example.org" }, token: "tok-role" }}
          onContinue={onContinue}
        />
      </QueryClientProvider>,
    );
    await initialFocus();
    expect(screen.getByText("si@example.org")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Se déconnecter" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Rôle/), "Responsable SI");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onContinue).toHaveBeenCalled());
    expect(updateAs).toHaveBeenCalledWith("tok-role", { role: "Responsable SI" });
    expect(update).not.toHaveBeenCalled();
    expect(isProfilePromptDismissed()).toBe(false);
  });

  it("demande l'identité d'une personne, photo comprise mais facultative", () => {
    renderDialog(PERSON);

    for (const label of ["Civilité", "Prénom", "Nom", "Téléphone", "Date de naissance"]) {
      expect(screen.getAllByLabelText(new RegExp(`^${label}`)).length).toBeGreaterThan(0);
    }
    expect(screen.getByRole("combobox", { name: /^Civilité/ })).toBeInTheDocument();
    // La photo est une invitation en tête de formulaire, plus un champ à part entière.
    expect(screen.getByRole("button", { name: "Ajouter ma photo de profil" })).toBeInTheDocument();
    expect(screen.queryByText("Photo de profil")).not.toBeInTheDocument();
  });

  it("ne demande que son rôle à un compte fonctionnel", () => {
    renderDialog(FUNCTIONAL);

    expect(screen.getByLabelText(/^Rôle/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Prénom/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter ma photo de profil" })).not.toBeInTheDocument();
    expect(screen.getByText(/Ce compte apparaît dans l'annuaire sous son rôle/)).toBeInTheDocument();
  });

  it("range la déconnexion à part des deux réponses à l'invite", () => {
    renderDialog(PERSON);

    // « Plus tard » dit ce que fait le bouton : l'invite revient à la prochaine connexion.
    const later = screen.getByRole("button", { name: "Plus tard" });
    const save = screen.getByRole("button", { name: "Enregistrer" });
    const logout = screen.getByRole("button", { name: "Se déconnecter" });
    // Se déconnecter vient en premier dans le pied (à gauche sur grand écran).
    expect(logout.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(later.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("liste les champs obligatoires manquants au lieu d'envoyer", async () => {
    const user = userEvent.setup();
    renderDialog(PERSON);

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(screen.getByText("Le formulaire est incomplet.")).toBeInTheDocument();
    expect(screen.getByText(/^Civilité\s*:/)).toBeInTheDocument();
    expect(screen.getByText(/^Nom\s*:/)).toBeInTheDocument();
    expect(screen.getByText(/^Date de naissance\s*:/)).toBeInTheDocument();
    expect(screen.queryByText(/^Prénom\s*:/)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /^Civilité/ })).toHaveFocus();
    expect(update).not.toHaveBeenCalled();
  });

  it("bloque un numéro incomplet avec un message clair", async () => {
    const user = userEvent.setup();
    renderDialog(COMPLETE);
    await initialFocus();

    const phone = screen.getByRole("searchbox", { name: /^Téléphone/ });
    await user.clear(phone);
    await user.type(phone, "06 12");
    // Comme dans la fiche d'un membre : l'envoi est verrouillé, et le bouton dit pourquoi.
    const save = screen.getByRole("button", { name: "Enregistrer" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription("Numéro de téléphone incomplet ou invalide.");
    await user.click(save);
    expect(update).not.toHaveBeenCalled();

    // Quitté, le champ le dit aussi.
    phone.focus();
    await user.tab();
    expect(phone).toHaveAccessibleDescription(/Numéro de téléphone incomplet ou invalide\./);
  });

  it("« Plus tard » remet l'invite à la prochaine connexion ; un enregistrement réussi, non", async () => {
    const user = userEvent.setup();
    renderDialog(PERSON);
    await user.click(screen.getByRole("button", { name: "Plus tard" }));
    expect(isProfilePromptDismissed()).toBe(true);

    cleanup();
    clearProfilePromptDismissal();
    update.mockResolvedValue({});
    renderDialog(COMPLETE);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    // L'envoi abouti, le dialogue se ferme de lui-même : ce n'est pas un « Plus tard ».
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Enregistrer" })).not.toHaveAttribute("aria-busy"),
    );
    expect(isProfilePromptDismissed()).toBe(false);
  });

  it("envoie la date de naissance en ISO, sans décalage de fuseau", async () => {
    const user = userEvent.setup();
    update.mockResolvedValue({});
    renderDialog(COMPLETE);

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0]).toEqual({
      gender: "female",
      first_name: "Ada",
      last_name: "Lovelace",
      phone: "+33612345678",
      birth_date: "2001-05-04",
    });
  });
});
