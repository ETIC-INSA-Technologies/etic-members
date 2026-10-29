import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Modal } from "./Modal";

/**
 * Callers mount and unmount the Modal themselves, so the focus behaviour is only observable
 * from a host that owns the open state and has a control to come back to.
 */
function Host() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Ouvrir
      </button>
      {open ? (
        <Modal
          title="Titre"
          onClose={() => setOpen(false)}
          footer={
            <button type="button" onClick={() => setOpen(false)}>
              Valider
            </button>
          }
        >
          <input aria-label="Nom" />
        </Modal>
      ) : null}
    </>
  );
}

/** Opens the dialog the way a user does: from a focused control. */
function open() {
  const trigger = screen.getByRole("button", { name: "Ouvrir" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

function press(key: string, init: KeyboardEventInit = {}) {
  fireEvent.keyDown(document.activeElement ?? document, { key, ...init });
}

afterEach(cleanup);

describe("Modal", () => {
  it("ferme sur Échap", () => {
    render(<Host />);
    open();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    press("Escape");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("prend le focus à l'ouverture et le rend à l'élément d'origine à la fermeture", () => {
    render(<Host />);
    const trigger = open();
    expect(screen.getByRole("dialog")).toHaveFocus();

    press("Escape");

    expect(trigger).toHaveFocus();
  });

  it("boucle le focus à l'intérieur du dialogue avec Tab et Maj+Tab", () => {
    render(<Host />);
    open();
    const fermer = screen.getByRole("button", { name: "Fermer" });
    const nom = screen.getByLabelText("Nom");
    const valider = screen.getByRole("button", { name: "Valider" });

    // Depuis le panneau (focus d'ouverture), Tab entre dans le dialogue par le début…
    press("Tab");
    expect(fermer).toHaveFocus();

    // …et Maj+Tab depuis le premier contrôle repart de la fin.
    press("Tab", { shiftKey: true });
    expect(valider).toHaveFocus();

    // Tab depuis le dernier contrôle revient au premier.
    press("Tab");
    expect(fermer).toHaveFocus();

    // Au milieu de la liste, le navigateur garde la main : rien n'est intercepté.
    nom.focus();
    const evenement = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    nom.dispatchEvent(evenement);
    expect(evenement.defaultPrevented).toBe(false);
    expect(nom).toHaveFocus();
  });

  it("bloque le défilement de l'arrière-plan tant qu'il est ouvert", () => {
    render(<Host />);
    open();
    expect(document.body.style.overflow).toBe("hidden");

    press("Escape");

    expect(document.body.style.overflow).toBe("");
  });

  it("Échap dans un dialogue ouvert par-dessus un autre ne ferme que celui du dessus", () => {
    function Nested() {
      const [inner, setInner] = useState(true);
      const [outerClosed, setOuterClosed] = useState(false);
      if (outerClosed) return null;
      return (
        <Modal title="Dessous" onClose={() => setOuterClosed(true)}>
          {inner ? (
            <Modal title="Dessus" onClose={() => setInner(false)}>
              <input aria-label="Nom" />
            </Modal>
          ) : null}
        </Modal>
      );
    }
    render(<Nested />);

    press("Escape");
    expect(screen.queryByRole("dialog", { name: "Dessus" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Dessous" })).toBeInTheDocument();
    // Le dialogue du dessous tient toujours la page.
    expect(document.body.style.overflow).toBe("hidden");

    press("Escape");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");
  });
});
