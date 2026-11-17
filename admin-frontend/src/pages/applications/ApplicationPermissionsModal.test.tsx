import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApplicationPermissionsModal } from "./ApplicationPermissionsModal";
import { permissionsApi } from "../../api/permissions";
import type { Application, Permission } from "../../types/api";

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => false }),
}));

vi.mock("../../api/permissions", () => ({
  permissionsApi: { list: vi.fn(), prefixes: vi.fn() },
}));

const entry = (code: string): Permission => ({
  id: code,
  code,
  name: code,
  description: null,
  scope: null,
  is_system: false,
  is_core: false,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
});

const APP = { id: "a1", code: "docs", name: "Docs" } as unknown as Application;

beforeEach(() => {
  const items = [entry("eticmembers.members.read"), entry("eticmembers.groups.read")];
  vi.mocked(permissionsApi.list)
    .mockReset()
    .mockResolvedValue({ items, total: items.length, limit: 200, offset: 0 });
  vi.mocked(permissionsApi.prefixes).mockReset().mockResolvedValue({ items: ["eticmembers"] });
});

afterEach(() => cleanup());

describe("ApplicationPermissionsModal", () => {
  it("garde la saisie : Échap demande d'abandonner, sauf si la sélection est revenue à l'initial", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    }
    render(
      <ApplicationPermissionsModal
        application={APP}
        initialPermissions={["eticmembers.groups.read"]}
        canManageCritical={false}
        onSubmit={vi.fn()}
        onClose={onClose}
      />,
      { wrapper: Wrapper },
    );
    const box = await screen.findByRole("checkbox", { name: "eticmembers.members.read" });
    await user.click(box);
    await user.keyboard("{Escape}");
    expect(await screen.findByText("Abandonner la saisie ?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Continuer la saisie" }));
    await user.click(box);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
