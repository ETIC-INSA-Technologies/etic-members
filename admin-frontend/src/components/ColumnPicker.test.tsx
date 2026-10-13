import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColumnPicker } from "./ColumnPicker";

afterEach(cleanup);

const LABELS: Record<string, string> = { email: "E-mail", phone: "Téléphone", status: "Statut" };

function renderPicker(onToggle = vi.fn(), errorCounts?: Map<string, number>) {
  render(
    <div>
      <button type="button">Ailleurs</button>
      <ColumnPicker
        order={["email", "phone", "status"]}
        visible={["email", "phone"]}
        labelOf={(key) => LABELS[key]}
        onToggle={onToggle}
        onReorder={vi.fn()}
        errorCounts={errorCounts}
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

  it("signale sur le bouton les erreurs d'une colonne masquée", () => {
    // « Statut » est masquée : ses deux lignes en erreur n'ont aucune cellule où s'afficher.
    const { summary } = renderPicker(vi.fn(), new Map([["status", 2]]));

    const flag = summary.querySelector(".badge-danger");
    expect(flag).not.toBeNull();
    // Une seule colonne concernée, quel que soit le nombre de lignes qu'elle met en défaut.
    expect(flag?.textContent).toBe("1 colonne en erreur");
    expect(flag?.getAttribute("title")).toContain("Statut");

    fireEvent.click(summary);
    expect(screen.getByText("Statut").closest(".column-picker-item")).toHaveClass("is-flagged");
  });

  it("ne signale rien quand la colonne en erreur est affichée", () => {
    // « Téléphone » est visible : ses cellules portent déjà le message, le répéter ici
    // ferait croire à un second problème.
    const { summary } = renderPicker(vi.fn(), new Map([["phone", 3]]));

    expect(summary.querySelector(".badge-danger")).toBeNull();

    fireEvent.click(summary);
    expect(screen.getByText("Téléphone").closest(".column-picker-item")).not.toHaveClass(
      "is-flagged",
    );
  });

  it("se referme avec Échap, et rend le focus au bouton", () => {
    const { summary, panel } = renderPicker();
    fireEvent.click(summary);

    fireEvent.keyDown(panel(), { key: "Escape" });
    expect(panel().open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });
});
