import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnPicker } from "./ColumnPicker";

afterEach(cleanup);

const LABELS: Record<string, string> = { email: "E-mail", phone: "Téléphone", status: "Statut" };

function renderPicker(onToggle = vi.fn()) {
  render(
    <div>
      <button type="button">Ailleurs</button>
      <ColumnPicker
        order={["email", "phone", "status"]}
        visible={["email", "phone"]}
        labelOf={(key) => LABELS[key]}
        onToggle={onToggle}
        onReorder={vi.fn()}
      />
    </div>,
  );
  const summary = screen.getByText(/^Colonnes/);
  const panel = () => summary.closest("details") as HTMLDetailsElement;
  return { summary, panel, onToggle };
}

describe("ColumnPicker", () => {
  it("se referme quand on appuie en dehors", () => {
    const { summary, panel } = renderPicker();

    fireEvent.click(summary);
    expect(panel().open).toBe(true);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Ailleurs" }));
    expect(panel().open).toBe(false);
  });

  it("reste ouvert tant qu'on règle ses colonnes", () => {
    const { summary, panel, onToggle } = renderPicker();
    fireEvent.click(summary);

    fireEvent.click(screen.getByText("Statut"));
    expect(onToggle).toHaveBeenCalledWith("status");
    // On en coche rarement une seule : le panneau ne se referme pas sous le curseur.
    expect(panel().open).toBe(true);

    fireEvent.pointerDown(screen.getByText("Téléphone"));
    expect(panel().open).toBe(true);
  });

  it("se referme avec Échap, et rend le focus au bouton", () => {
    const { summary, panel } = renderPicker();
    fireEvent.click(summary);

    fireEvent.keyDown(panel(), { key: "Escape" });
    expect(panel().open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });
});
