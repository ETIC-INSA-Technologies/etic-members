import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationFormModal } from "./ApplicationFormModal";

afterEach(cleanup);

describe("ApplicationFormModal", () => {
  it("Échap ferme sans confirmation, même après une saisie", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ApplicationFormModal mode="create" onSubmit={vi.fn()} onClose={onClose} />);
    const nom = await screen.findByRole("textbox", { name: /^Nom affiché/ });
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
    );
    await user.type(nom, "Docs");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
