import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GroupFormModal } from "./GroupFormModal";
import { permissionsApi } from "../../api/permissions";
import type { Group, Permission } from "../../types/api";

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => false }),
}));

vi.mock("../../api/permissions", () => ({
  permissionsApi: { list: vi.fn(), prefixes: vi.fn() },
}));

const entry = (code: string, is_system = false): Permission => ({
  id: code,
  code,
  name: code,
  description: null,
  scope: null,
  is_system,
  is_core: false,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
});

const SUPERADMIN: Group = {
  id: "g1",
  code: "superadmin",
  name: "Superadministrateurs",
  description: "Tous les droits",
  is_system: true,
  is_core: true,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
};

function renderModal(props: Partial<Parameters<typeof GroupFormModal>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<GroupFormModal mode="create" onSubmit={onSubmit} onClose={onClose} {...props} />, {
    wrapper: Wrapper,
  });
  return { onSubmit, onClose };
}

beforeEach(() => {
  const items = [entry("*", true), entry("eticmembers.members.read")];
  vi.mocked(permissionsApi.list)
    .mockReset()
    .mockResolvedValue({ items, total: items.length, limit: 200, offset: 0 });
  vi.mocked(permissionsApi.prefixes).mockReset().mockResolvedValue({ items: ["eticmembers"] });
});

afterEach(() => cleanup());

describe("GroupFormModal", () => {
  it("crée un groupe avec ses droits, le code mis en snake case", async () => {
    const user = userEvent.setup();
    const { onSubmit, onClose } = renderModal();
    const code = await screen.findByRole("textbox", { name: /^Code/ });
    await waitFor(() => expect(code).toHaveFocus());
    // Collé d'un coup : tapé touche à touche, le « _ » final serait retiré à chaque frappe.
    await user.click(code);
    await user.paste("Bureau Élargi");
    await user.type(screen.getByRole("textbox", { name: /^Nom affiché/ }), "Bureau élargi");
    await user.click(await screen.findByRole("checkbox", { name: "eticmembers.members.read" }));
    expect(screen.getByText("1 droit sélectionné.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(onSubmit).toHaveBeenCalledWith({
      code: "bureau_elargi",
      name: "Bureau élargi",
      description: "",
      permissions: ["eticmembers.members.read"],
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("refuse l'envoi sans nom, en le disant", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderModal();
    await user.type(await screen.findByRole("textbox", { name: /^Code/ }), "bureau");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nom affiché : obligatoire");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("fige le joker du groupe superadministrateur et le code en modification", async () => {
    renderModal({ mode: "edit", initial: SUPERADMIN, initialPermissions: ["*"] });
    expect(await screen.findByRole("dialog", { name: "Modifier le groupe" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^Code/ })).toBeDisabled();
    const wildcard = await screen.findByRole("checkbox", { name: "* Droit critique" });
    expect(wildcard).toHaveAttribute("aria-checked", "true");
    expect(wildcard).toHaveAttribute("aria-disabled", "true");
    expect(wildcard).toHaveAccessibleDescription(
      "Droit indispensable au groupe superadministrateur : retrait impossible",
    );
  });

  it("garde la saisie : Échap demande d'abandonner, sauf si tout est revenu à l'initial", async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal();
    const nom = await screen.findByRole("textbox", { name: /^Nom affiché/ });
    await waitFor(() => expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement));
    await user.type(nom, "Bu");
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Abandonner la saisie ?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
    await user.clear(nom);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
