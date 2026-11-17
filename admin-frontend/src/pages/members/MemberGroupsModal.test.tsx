import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemberGroupsModal } from "./MemberGroupsModal";
import { groupsApi } from "../../api/groups";
import type { Group } from "../../types/api";

vi.mock("../../api/groups", () => ({ groupsApi: { list: vi.fn() } }));

const group = (code: string, is_system = false): Group => ({
  id: code,
  code,
  name: code.toUpperCase(),
  description: null,
  is_system,
  is_core: false,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
});

const INHERITED = [
  { code: "bureau", name: "BUREAU", position_code: "president", position_name: "Président" },
  { code: "dsi", name: "DSI", position_code: "president", position_name: "Président" },
];

function renderModal(onSubmit: (codes: string[]) => Promise<unknown>, onClose = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(
    // `dsi` est à la fois direct et imposé par le poste.
    <MemberGroupsModal
      initialGroups={["dsi", "lecteurs"]}
      inheritedGroups={INHERITED}
      onSubmit={onSubmit}
      onClose={onClose}
    />,
    { wrapper: Wrapper },
  );
  return onClose;
}

beforeEach(() => {
  vi.mocked(groupsApi.list)
    .mockReset()
    .mockResolvedValue({
      items: [group("bureau", true), group("dsi"), group("lecteurs"), group("tresorerie")],
    } as Awaited<ReturnType<typeof groupsApi.list>>);
});

afterEach(() => cleanup());

describe("MemberGroupsModal", () => {
  it("fige les groupes du poste, cochés, et dit pourquoi", async () => {
    renderModal(vi.fn());
    const bureau = await screen.findByRole("checkbox", { name: "BUREAU Groupe critique" });
    expect(bureau).toHaveAttribute("aria-checked", "true");
    expect(bureau).toHaveAttribute("aria-disabled", "true");
    expect(bureau).toHaveAccessibleDescription(
      "Groupe imposé par le poste « Président » : il ne peut pas être retiré manuellement.",
    );
    expect(screen.getByRole("checkbox", { name: "TRESORERIE" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("group", { name: "Groupes de droits" })).toBeInTheDocument();
  });

  it("n'envoie que les groupes directs, y compris ceux aussi imposés par le poste", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = renderModal(onSubmit);
    await user.click(await screen.findByRole("checkbox", { name: "TRESORERIE" }));
    await user.click(screen.getByRole("checkbox", { name: "LECTEURS" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit).toHaveBeenCalledWith(["dsi", "tresorerie"]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("reste ouvert et affiche l'erreur d'un enregistrement refusé", async () => {
    const user = userEvent.setup();
    const onClose = renderModal(vi.fn().mockRejectedValue(new Error("Groupe introuvable")));
    await screen.findByRole("checkbox", { name: "TRESORERIE" });
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Groupe introuvable");
    expect(screen.getByRole("dialog", { name: "Groupes du membre" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("garde la saisie : Échap demande d'abandonner, sauf si la sélection est revenue à l'initial", async () => {
    const user = userEvent.setup();
    const onClose = renderModal(vi.fn());
    const tresorerie = await screen.findByRole("checkbox", { name: "TRESORERIE" });
    await user.click(tresorerie);
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Abandonner la saisie ?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
    await user.click(tresorerie);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
