import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationFormModal } from "./ApplicationFormModal";

afterEach(cleanup);

describe("ApplicationFormModal", () => {
  it("garde la saisie : Échap demande d'abandonner, sauf sans saisie", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ApplicationFormModal mode="create" onSubmit={vi.fn()} onClose={onClose} />);
    const nom = await screen.findByRole("textbox", { name: /^Nom affiché/ });
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
    );
    await user.type(nom, "Docs");
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Abandonner la saisie ?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
    await user.clear(nom);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
