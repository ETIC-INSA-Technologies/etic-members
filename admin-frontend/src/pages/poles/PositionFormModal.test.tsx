import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PositionFormModal } from "./PositionFormModal";

vi.mock("../../api/groups", () => ({
  groupsApi: { list: async () => ({ items: [], total: 0 }) },
}));
vi.mock("../../api/poles", () => ({
  polesApi: { list: async () => ({ items: [{ code: "bureau", name: "Bureau" }] }) },
}));

afterEach(cleanup);

describe("PositionFormModal", () => {
  it("garde la saisie : Échap demande d'abandonner, sauf si tout est revenu à l'initial", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }
    render(
      <PositionFormModal
        mode="edit"
        initial={{ name: "Trésorier", pole: "bureau", category: "treasurer" }}
        onSubmit={vi.fn()}
        onClose={onClose}
      />,
      { wrapper: Wrapper },
    );
    const nom = await screen.findByRole("textbox", { name: /^Nom du poste/ });
    await waitFor(() => expect(nom).toHaveFocus());
    await user.type(nom, "s");
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Abandonner la saisie ?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
    await user.type(nom, "{Backspace}");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
