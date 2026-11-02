import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { NotFoundPage } from "./NotFoundPage";

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/nulle-part"]}>
      <NotFoundPage />
    </MemoryRouter>,
  );
}

describe("NotFoundPage", () => {
  it("titre la page en h1 et renvoie à l'accueil", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Page introuvable" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Retour à l'accueil" })).toHaveAttribute("href", "/");
  });

  it("nomme l'onglet, puis rend son titre en partant", () => {
    document.title = "ETIC Members";
    const { unmount } = renderPage();
    expect(document.title).toBe("Page introuvable | ETIC Members");
    unmount();
    expect(document.title).toBe("ETIC Members");
  });
});
