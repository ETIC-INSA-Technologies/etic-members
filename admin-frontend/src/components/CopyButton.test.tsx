import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "./CopyButton";

function stubClipboard() {
  const writeText = vi.fn((_text: string) => Promise.resolve());
  Object.assign(navigator, { clipboard: { writeText } });
  return writeText;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CopyButton", () => {
  it("est une icône sans texte visible, nommée par son libellé", () => {
    render(<CopyButton value="x" label="Copier l'URL" />);
    const button = screen.getByRole("button", { name: "Copier l'URL" });
    expect(button).toHaveAttribute("title", "Copier l'URL");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button).not.toHaveTextContent("Copier");
  });

  it("copie la valeur, le signale et prévient l'appelant", async () => {
    const writeText = stubClipboard();
    const onCopied = vi.fn();
    render(<CopyButton value="https://exemple" onCopied={onCopied} />);

    fireEvent.click(screen.getByRole("button", { name: "Copier" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://exemple"));
    const done = await screen.findByRole("button", { name: "Copié !" });
    expect(done).toHaveClass("is-copied");
    expect(onCopied).toHaveBeenCalledTimes(1);
  });
});
