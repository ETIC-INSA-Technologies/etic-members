import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

afterEach(cleanup);

function renderTyped(expected = "14") {
  const onConfirm = vi.fn();
  render(
    <ConfirmDialog
      title="Supprimer plusieurs membres"
      message="Supprimer définitivement les membres suivants ?"
      confirmLabel="Supprimer définitivement"
      typedConfirmation={{
        expected,
        label: "Saisissez en chiffres le nombre de membres à supprimer",
        mismatchMessage: "Ce n'est pas le nombre de membres sélectionnés.",
        numeric: true,
      }}
      onConfirm={onConfirm}
      onCancel={() => {}}
    />,
  );
  const input = screen.getByLabelText("Saisissez en chiffres le nombre de membres à supprimer");
  const confirm = screen.getByRole("button", { name: "Supprimer définitivement" });
  return { onConfirm, input, confirm };
}

describe("ConfirmDialog — saisie de confirmation", () => {
  it("bloque la confirmation tant que le nombre n'est pas saisi, sans jamais l'afficher", () => {
    const { input, confirm } = renderTyped();
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(confirm).toBeDisabled();
    expect(document.body).not.toHaveTextContent("14");
  });

  it("ne signale l'erreur qu'une fois la saisie complète", () => {
    const { input, confirm } = renderTyped();

    fireEvent.change(input, { target: { value: "1" } });
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.change(input, { target: { value: "15" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Ce n'est pas le nombre");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toBeDisabled();
  });

  it("confirme au bon nombre, au clic comme avec Entrée", () => {
    const { input, confirm, onConfirm } = renderTyped();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: " 14 " } });
    expect(confirm).toBeEnabled();
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("reste une confirmation simple sans saisie demandée", () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog title="Supprimer" message="Sûr ?" onConfirm={onConfirm} onCancel={() => {}} />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirmer" }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
