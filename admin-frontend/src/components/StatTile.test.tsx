import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StatTile } from "./StatTile";

afterEach(cleanup);

describe("StatTile", () => {
  it("porte la tonalité sur la valeur, en texte", () => {
    render(<StatTile label="Sauvegardes" value="En retard" tone="danger" hint="Base il y a 9 j" />);
    const value = screen.getByText("En retard");
    expect(value).toHaveClass("stat-value", "tone-danger");
    expect(screen.getByText("Base il y a 9 j")).toHaveClass("stat-hint");
  });

  it("est neutre par défaut et omet un contexte absent", () => {
    const { container } = render(<StatTile label="Fichiers stockés" value={12} />);
    expect(screen.getByText("12")).toHaveClass("tone-neutral");
    expect(container.querySelector(".stat-hint")).toBeNull();
  });
});
