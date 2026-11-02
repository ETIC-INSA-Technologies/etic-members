import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequirePermission } from "./RequirePermission";

const granted = new Set<string>();
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ hasPermission: (p: string) => granted.has(p) }),
}));

afterEach(() => cleanup());

describe("RequirePermission", () => {
  it("affiche le contenu quand une des permissions est détenue", () => {
    granted.clear();
    granted.add("b");
    render(<RequirePermission anyOf={["a", "b"]}>contenu</RequirePermission>);
    expect(screen.getByText("contenu")).toBeInTheDocument();
  });

  it("explique le refus sinon", () => {
    granted.clear();
    render(<RequirePermission anyOf={["a", "b"]}>contenu</RequirePermission>);
    expect(screen.queryByText("contenu")).not.toBeInTheDocument();
    expect(screen.getByText(/permission nécessaire \(a ou b\)/)).toBeInTheDocument();
  });
});
