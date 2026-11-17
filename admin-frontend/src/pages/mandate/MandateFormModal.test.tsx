import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MandateFormModal } from "./MandateFormModal";

vi.mock("../../api/members", () => ({
  membersApi: {
    list: async () => ({
      items: [
        {
          id: "m1",
          first_name: "Ada",
          last_name: "Lovelace",
          email: "ada@etic-insa.com",
          role: null,
          account_type: "person",
        },
      ],
      total: 1,
    }),
  },
}));
vi.mock("../../api/positions", () => ({
  positionsApi: {
    list: async () => ({
      items: [{ id: "p1", name: "Trésorier", code: "TRESO", pole: "bureau" }],
      total: 1,
    }),
  },
}));
vi.mock("../../api/poles", () => ({
  polesApi: { list: async () => ({ items: [{ code: "bureau", name: "Bureau" }] }) },
}));
vi.mock("../../api/mandate", () => ({
  mandateApi: {
    mandateYears: async () => ({ current: "2026-2027", selectable: ["2025-2026", "2026-2027"] }),
  },
}));

afterEach(cleanup);

function renderModal(props: Partial<Parameters<typeof MandateFormModal>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const onSubmit = vi.fn(async () => {});
  const onClose = vi.fn();
  render(<MandateFormModal onSubmit={onSubmit} onClose={onClose} {...props} />, { wrapper });
  return { onSubmit, onClose };
}

describe("MandateFormModal", () => {
  it("crée un mandat : membre et poste cherchés, année par défaut", async () => {
    const user = userEvent.setup();
    const { onSubmit, onClose } = renderModal({ initial: { mandate_year: "2026-2027" } });

    const creer = await screen.findByRole("button", { name: "Créer" });
    expect(creer).toHaveAttribute("aria-disabled", "true");

    await user.click(screen.getByRole("combobox", { name: "Membre" }));
    await user.click(await screen.findByRole("option", { name: /Ada Lovelace/ }));
    await user.click(screen.getByRole("combobox", { name: "Poste" }));
    await user.click(await screen.findByRole("option", { name: /Trésorier/ }));

    expect(screen.getByLabelText("Pôle")).toHaveValue("Bureau");
    expect(screen.getByRole("combobox", { name: "Année de mandat" })).toHaveTextContent(
      "2026-2027",
    );

    await user.click(creer);
    expect(onSubmit).toHaveBeenCalledWith({
      member_id: "m1",
      position_id: "p1",
      mandate_year: "2026-2027",
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("garde le dialogue ouvert et affiche l'erreur d'un envoi refusé", async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal({
      mode: "edit",
      lockedMemberId: "m1",
      lockedMemberLabel: "Ada Lovelace (ada@etic-insa.com)",
      initial: { member_id: "m1", position_id: "p1", mandate_year: "2025-2026" },
      onSubmit: async () => {
        throw new Error("Ce membre a déjà un mandat cette année.");
      },
    });

    expect(await screen.findByLabelText(/Membre/)).toHaveValue("Ada Lovelace (ada@etic-insa.com)");
    expect(screen.getByLabelText(/Membre/)).toBeDisabled();
    const enregistrer = screen.getByRole("button", { name: "Enregistrer" });
    await waitFor(() => expect(enregistrer).toHaveAttribute("aria-disabled", "false"));
    await user.click(enregistrer);
    expect(await screen.findByText("Ce membre a déjà un mandat cette année.")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("garde la saisie : Échap demande d'abandonner une fois le poste choisi, pas avant", async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal({ initial: { mandate_year: "2026-2027" } });
    await screen.findByRole("button", { name: "Créer" });
    await user.click(screen.getByRole("combobox", { name: "Poste" }));
    await user.click(await screen.findByRole("option", { name: /Trésorier/ }));
    expect(screen.getByLabelText("Pôle")).toHaveValue("Bureau");
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(await screen.findByText("Abandonner la saisie ?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ferme directement sans saisie", async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal({ initial: { mandate_year: "2026-2027" } });
    await screen.findByRole("button", { name: "Créer" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByText("Abandonner la saisie ?")).not.toBeInTheDocument();
  });
});
