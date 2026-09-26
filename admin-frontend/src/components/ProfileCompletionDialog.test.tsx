import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileCompletionDialog } from "./ProfileCompletionDialog";
import type { MeResponse } from "../types/api";

const auth = vi.hoisted(() => ({ me: null as MeResponse | null }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ me: auth.me, refresh: vi.fn(), logout: vi.fn() }),
}));

const PERSON = {
  member_id: "11111111-1111-1111-1111-111111111111",
  account_type: "person",
  is_superadmin: false,
  profile: { gender: null, first_name: "Dev", last_name: null, phone: null, birth_date: null },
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

afterEach(() => {
  cleanup();
  auth.me = null;
});

describe("ProfileCompletionDialog", () => {
  it("demande l'identité d'une personne, photo comprise mais facultative", () => {
    renderDialog(PERSON);

    for (const label of ["Civilité", "Prénom", "Nom", "Téléphone", "Date de naissance"]) {
      expect(screen.getByLabelText(new RegExp(`^${label}`))).toBeInTheDocument();
    }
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
    expect(screen.getByRole("button", { name: "Plus tard" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enregistrer" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Se déconnecter" })).toHaveClass("btn-ghost");
  });
});
