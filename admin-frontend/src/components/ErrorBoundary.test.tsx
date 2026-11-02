import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

function Casse(): never {
  throw new Error("boum");
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  it("remplace une page cassée par un message, avec le rappel sur le brouillon", () => {
    render(
      <ErrorBoundary scope="la page">
        <Casse />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/dans la page/);
    expect(screen.getByText(/votre brouillon est enregistré sur le serveur/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("rend les enfants quand tout va bien", () => {
    render(<ErrorBoundary>ok</ErrorBoundary>);
    expect(screen.getByText("ok")).toBeInTheDocument();
  });
});
