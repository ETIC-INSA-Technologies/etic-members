import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { UserMenu } from "./UserMenu";

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function renderMenu(props: Partial<Parameters<typeof UserMenu>[0]> = {}) {
  const onLogout = vi.fn();
  render(
    <MemoryRouter initialEntries={["/members"]}>
      <UserMenu
        preview={<span>Ada Lovelace</span>}
        profilePath="/profile"
        profileActive={false}
        showSettings
        onLogout={onLogout}
        {...props}
      />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  return { onLogout, toggle: screen.getByRole("button", { name: "Menu du compte" }) };
}

afterEach(cleanup);

describe("UserMenu", () => {
  it("ouvre un menu avec profil, réglages et déconnexion, focus sur la première entrée", () => {
    const { toggle } = renderMenu();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items).toEqual(["Mon profil", "Paramètres", "Se déconnecter"]);
    expect(screen.getByRole("menuitem", { name: "Mon profil" })).toHaveFocus();
  });

  it("n'offre ni profil ni réglages quand le compte n'y a pas accès", () => {
    const { toggle } = renderMenu({ profilePath: null, showSettings: false });
    fireEvent.click(toggle);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Se déconnecter",
    ]);
  });

  it("navigue et referme le menu", () => {
    const { toggle } = renderMenu();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("menuitem", { name: "Paramètres" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/settings");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("délègue la déconnexion (qui passe par la confirmation du Layout)", () => {
    const { toggle, onLogout } = renderMenu();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("menuitem", { name: "Se déconnecter" }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it("se pilote au clavier et rend le focus au déclencheur avec Échap", () => {
    const { toggle } = renderMenu();
    fireEvent.keyDown(toggle, { key: "ArrowDown" });
    const menu = screen.getByRole("menu", { name: "Compte" });
    fireEvent.keyDown(menu, { key: "End" });
    expect(screen.getByRole("menuitem", { name: "Se déconnecter" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Mon profil" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(toggle).toHaveFocus();
  });
});
