import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { DetailHeader } from "./DetailHeader";

afterEach(cleanup);

function renderHeader(props: Partial<Parameters<typeof DetailHeader>[0]> = {}) {
  return render(
    <MemoryRouter>
      <DetailHeader title="Ada Lovelace" parent={{ label: "Comptes membres", to: "/members" }} {...props} />
    </MemoryRouter>,
  );
}

describe("DetailHeader", () => {
  it("affiche un fil d'Ariane qui ramène à la liste", () => {
    renderHeader();
    const crumb = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    expect(crumb).toHaveTextContent("Comptes membresAda Lovelace");
    expect(screen.getByRole("link", { name: "Comptes membres" })).toHaveAttribute("href", "/members");
    expect(screen.getByRole("heading", { level: 1, name: "Ada Lovelace" })).toBeInTheDocument();
  });

  it("en mode compact, ne titre la page qu'une fois, dans le fil d'Ariane", () => {
    renderHeader({ compact: true, actions: <button>Modifier</button> });
    const crumb = screen.getByRole("navigation", { name: "Fil d'Ariane" });
    const heading = screen.getByRole("heading", { level: 1, name: "Ada Lovelace" });
    expect(crumb).toContainElement(heading);
    expect(screen.getAllByText("Ada Lovelace")).toHaveLength(1);
    // Les actions passent sur la ligne du fil d'Ariane, hors du bloc titre supprimé.
    expect(screen.getByRole("button", { name: "Modifier" })).toBeInTheDocument();
    expect(document.querySelector(".page-header")).toBeNull();
  });

  it("n'affiche pas « Plus d'actions » sans action à y ranger", () => {
    renderHeader();
    expect(screen.queryByRole("button", { name: "Plus d'actions" })).not.toBeInTheDocument();
  });

  it("range les actions rares dans un menu, et n'exécute pas une entrée désactivée", () => {
    const onDelete = vi.fn();
    const onLocked = vi.fn();
    renderHeader({
      overflow: [
        { label: "Archiver", onSelect: onLocked, disabled: true, title: "Bloqué" },
        { label: "Supprimer", onSelect: onDelete, danger: true },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Plus d'actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Archiver" }));
    expect(onLocked).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Supprimer" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
