import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BulkActionBar } from "./BulkActionBar";
import { RowCheckbox } from "./RowCheckbox";

afterEach(cleanup);

function renderBar(count: number, onClear = vi.fn()) {
  render(
    <BulkActionBar count={count} label="fichiers sélectionnés" onClear={onClear}>
      <button type="button">Supprimer la sélection</button>
    </BulkActionBar>,
  );
  return onClear;
}

describe("BulkActionBar", () => {
  it("n'affiche rien sans sélection", () => {
    renderBar(0);
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("affiche le nombre, le libellé et les actions dans une barre d'outils nommée", () => {
    renderBar(3);
    const toolbar = screen.getByRole("toolbar", { name: "3 fichiers sélectionnés" });
    expect(toolbar).toContainElement(screen.getByRole("button", { name: "Supprimer la sélection" }));
  });

  it("« Annuler » et Échap vident la sélection", () => {
    const onClear = renderBar(2);
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClear).toHaveBeenCalledTimes(2);
  });

  it("Échap est laissé au champ de saisie ou à la boîte de dialogue ouverte", () => {
    const onClear = renderBar(2);
    render(<input aria-label="Recherche" />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Recherche" }), { key: "Escape" });

    render(<div role="dialog" />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClear).not.toHaveBeenCalled();
  });
});

describe("RowCheckbox", () => {
  it("signale un Maj+clic pour étendre la sélection à une plage", () => {
    const onToggle = vi.fn();
    render(<RowCheckbox checked={false} onToggle={onToggle} label="Sélectionner Alice" />);
    const box = screen.getByRole("checkbox", { name: "Sélectionner Alice" });

    fireEvent.click(box);
    fireEvent.click(box, { shiftKey: true });
    expect(onToggle.mock.calls).toEqual([[false], [true]]);
  });
});
