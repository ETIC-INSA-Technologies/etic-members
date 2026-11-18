import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PoleFormModal } from "./PoleFormModal";

afterEach(cleanup);

describe("PoleFormModal", () => {
  it("Échap ferme sans confirmation, même après une saisie", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <PoleFormModal
        mode="edit"
        initial={{ name: "Marketing" }}
        onSubmit={vi.fn()}
        onClose={onClose}
      />,
    );
    const nom = await screen.findByRole("textbox", { name: /^Nom du pôle/ });
    await waitFor(() => expect(nom).toHaveFocus());
    await user.type(nom, "s");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
