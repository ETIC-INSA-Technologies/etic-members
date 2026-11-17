import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PermissionFormModal } from "./PermissionFormModal";
import type { Permission } from "../../types/api";

afterEach(cleanup);

const PERMISSION = {
  id: "p1",
  code: "app.ressource.action",
  name: "Une action",
  description: null,
} as unknown as Permission;

describe("PermissionFormModal", () => {
  it("garde la saisie : Échap demande d'abandonner, sauf si tout est revenu à l'initial", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <PermissionFormModal
        mode="edit"
        initial={PERMISSION}
        onSubmit={vi.fn()}
        onClose={onClose}
      />,
    );
    const nom = await screen.findByRole("textbox", { name: /^Nom affiché/ });
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
    );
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
