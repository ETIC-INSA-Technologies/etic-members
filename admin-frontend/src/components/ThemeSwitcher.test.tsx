import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeSwitcher } from "./ThemeSwitcher";
import type { ThemePreference } from "../types/api";

const auth = vi.hoisted(() => ({
  theme: "system" as ThemePreference,
  setTheme: vi.fn<(theme: ThemePreference) => Promise<void>>(),
}));

vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ me: { preferences: { theme: auth.theme } }, setTheme: auth.setTheme }),
}));

beforeEach(() => {
  auth.theme = "system";
  auth.setTheme.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

const toggle = () => screen.getByRole("button", { name: /^Thème :/ });
const openMenu = () => {
  fireEvent.click(toggle());
  return screen.getByRole("menu", { name: "Thème de l'interface" });
};

describe("ThemeSwitcher", () => {
  it("nomme le thème actif sur le bouton, menu fermé", () => {
    auth.theme = "dark";
    render(<ThemeSwitcher />);

    expect(toggle()).toHaveAccessibleName("Thème : Sombre");
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("ouvre un menu des trois thèmes, l'actif coché et focalisé", async () => {
    render(<ThemeSwitcher />);
    openMenu();

    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["Clair", "Système", "Sombre"]);
    const system = screen.getByRole("menuitemradio", { name: "Système" });
    expect(system).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(system).toHaveFocus());
  });

  it("enregistre le thème choisi, referme le menu et rend le focus au bouton", () => {
    render(<ThemeSwitcher />);
    openMenu();

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Sombre" }));

    expect(auth.setTheme).toHaveBeenCalledWith("dark");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(toggle()).toHaveFocus();
  });

  it("ne rappelle pas le serveur quand on rechoisit le thème actif", () => {
    render(<ThemeSwitcher />);
    openMenu();

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Système" }));

    expect(auth.setTheme).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("se parcourt aux flèches, en boucle", async () => {
    render(<ThemeSwitcher />);
    const menu = openMenu();
    await waitFor(() => expect(screen.getByRole("menuitemradio", { name: "Système" })).toHaveFocus());

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(screen.getByRole("menuitemradio", { name: "Sombre" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(screen.getByRole("menuitemradio", { name: "Clair" })).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(screen.getByRole("menuitemradio", { name: "Sombre" })).toHaveFocus();
  });

  it("se referme sur Échap sans que l'événement n'atteigne la fenêtre (tiroir mobile)", () => {
    const onWindowKeyDown = vi.fn();
    window.addEventListener("keydown", onWindowKeyDown);
    render(<ThemeSwitcher />);
    const menu = openMenu();

    fireEvent.keyDown(menu, { key: "Escape" });

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(toggle()).toHaveFocus();
    expect(onWindowKeyDown).not.toHaveBeenCalled();
    window.removeEventListener("keydown", onWindowKeyDown);
  });

  it("se referme sur un clic ailleurs", () => {
    render(
      <>
        <ThemeSwitcher />
        <p>ailleurs</p>
      </>,
    );
    openMenu();

    fireEvent.pointerDown(screen.getByText("ailleurs"));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("signale un enregistrement raté", async () => {
    auth.setTheme.mockRejectedValue(new Error("500"));
    render(<ThemeSwitcher />);
    openMenu();

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Clair" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Thème non enregistré");
  });
});
