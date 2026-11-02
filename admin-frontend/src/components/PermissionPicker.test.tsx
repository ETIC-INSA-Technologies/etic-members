import { useState } from "react";
import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PermissionPicker } from "./PermissionPicker";
import { permissionsApi } from "../api/permissions";
import type { Permission, PermissionsListParams } from "../types/api";

// Sans `access.manage`, les applications ne sont pas lues : les préfixes s'affichent tels quels,
// sauf celui de l'application hôte (« ETIC Members »).
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: () => false }),
}));

vi.mock("../api/permissions", () => ({
  permissionsApi: { list: vi.fn(), prefixes: vi.fn() },
}));

const entry = (code: string, is_system = false, name = code): Permission => ({
  id: code,
  code,
  name,
  description: null,
  scope: null,
  is_system,
  is_core: false,
  created_at: "2026-09-03T10:00:00Z",
  updated_at: "2026-09-03T10:00:00Z",
});

const CATALOG: Permission[] = [
  entry("*", true),
  entry("eticdocs.read", false, "Lire les documents"),
  entry("eticmembers.members.read"),
  entry("eticmembers.groups.manage", true),
];

/** Le formulaire qui tient la sélection, et la montre pour que le test la lise. */
function Harness({
  initial = [],
  lockReason,
}: {
  initial?: string[];
  lockReason?: (p: Permission) => string | undefined;
}) {
  const [selected, setSelected] = useState(initial);
  return (
    <>
      <PermissionPicker
        label="Droits du groupe"
        help="Aide du champ."
        selected={selected}
        onSelectedChange={setSelected}
        exclude={(p) => p.code === "*"}
        lockReason={lockReason}
      />
      <output aria-label="Sélection">{[...selected].sort().join(",")}</output>
    </>
  );
}

function renderPicker(props: Parameters<typeof Harness>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  render(<Harness {...props} />, { wrapper: Wrapper });
}

const box = (code: string) =>
  screen.getByRole("checkbox", {
    name: (name) => name.startsWith(code) && !/[a-z0-9_.]/.test(name.charAt(code.length)),
  });

beforeEach(() => {
  vi.mocked(permissionsApi.list)
    .mockReset()
    .mockImplementation(async (params: PermissionsListParams = {}) => {
      const items = CATALOG.filter((p) => !params.app || p.code.startsWith(`${params.app}.`));
      return { items, total: items.length, limit: params.limit ?? 50, offset: 0 };
    });
  vi.mocked(permissionsApi.prefixes)
    .mockReset()
    .mockResolvedValue({ items: ["eticdocs", "eticmembers"] });
});

afterEach(() => cleanup());

describe("PermissionPicker", () => {
  it("demande le catalogue entier et nomme la grille par le libellé du champ", async () => {
    renderPicker();
    const group = await screen.findByRole("group", { name: "Droits du groupe" });
    expect(group).toHaveAccessibleDescription("Aide du champ.");
    expect(within(group).getAllByRole("checkbox")).toHaveLength(3);
    expect(permissionsApi.list).toHaveBeenCalledWith({ limit: 200, app: undefined }, expect.anything());
    // `exclude` retire le joker ; le cadenas et le nom suivent le code.
    expect(within(group).queryByRole("checkbox", { name: /^\*/ })).not.toBeInTheDocument();
    expect(box("eticmembers.groups.manage")).toHaveAccessibleName("eticmembers.groups.manage Droit critique");
    expect(box("eticdocs.read")).toHaveAccessibleName("eticdocs.read Lire les documents");
  });

  it("filtre par application sans toucher la sélection", async () => {
    const user = userEvent.setup();
    renderPicker({ initial: ["eticmembers.members.read"] });
    await user.click(await screen.findByRole("checkbox", { name: /^eticdocs\.read/ }));
    expect(screen.getByRole("status", { name: "Sélection" })).toHaveTextContent(
      "eticdocs.read,eticmembers.members.read",
    );

    await user.click(screen.getByRole("combobox", { name: "Limiter aux droits d'une application" }));
    await user.click(await screen.findByRole("option", { name: "ETIC Members" }));
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: /^eticdocs\.read/ })).not.toBeInTheDocument(),
    );
    expect(permissionsApi.list).toHaveBeenLastCalledWith({ limit: 200, app: "eticmembers" }, expect.anything());
    expect(box("eticmembers.members.read")).toHaveAttribute("aria-checked", "true");

    // Une case cochée sous un filtre s'ajoute à celles cochées ailleurs.
    await user.click(box("eticmembers.groups.manage"));
    expect(screen.getByRole("status", { name: "Sélection" })).toHaveTextContent(
      "eticdocs.read,eticmembers.groups.manage,eticmembers.members.read",
    );

    await user.click(screen.getByRole("combobox", { name: "Limiter aux droits d'une application" }));
    await user.click(await screen.findByRole("option", { name: "Toutes les applications" }));
    expect(await screen.findByRole("checkbox", { name: /^eticdocs\.read/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("fige une case verrouillée et dit pourquoi", async () => {
    const user = userEvent.setup();
    renderPicker({
      initial: ["eticmembers.groups.manage"],
      lockReason: (p) => (p.is_system ? "Droit critique : retrait impossible" : undefined),
    });
    await screen.findByRole("group", { name: "Droits du groupe" });
    const locked = box("eticmembers.groups.manage");
    expect(locked).toHaveAttribute("aria-disabled", "true");
    expect(locked).toHaveAccessibleDescription("Droit critique : retrait impossible");
    expect(box("eticmembers.members.read")).not.toHaveAttribute("aria-disabled");

    await user.click(locked);
    expect(locked).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("status", { name: "Sélection" })).toHaveTextContent("eticmembers.groups.manage");
  });

  it("signale un catalogue illisible au lieu d'une grille vide", async () => {
    vi.mocked(permissionsApi.list).mockRejectedValue(new Error("Catalogue indisponible"));
    renderPicker();
    expect(await screen.findByRole("alert")).toHaveTextContent("Catalogue indisponible");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByText("Aucun droit disponible.")).not.toBeInTheDocument();
  });
});
