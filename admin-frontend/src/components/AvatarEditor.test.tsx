import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AvatarEditor } from "./AvatarEditor";
import { apiLong } from "../api/client";

/**
 * happy-dom decodes no image and has no canvas: the object URL, the image's natural size and
 * the canvas export are stubbed, which is enough to drive the dialog's flow end to end.
 */
const drawImage = vi.fn();

beforeEach(() => {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:photo");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
    fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    function (callback, type) {
      callback(new Blob(["x"], { type }));
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  drawImage.mockClear();
});

function setup() {
  const onSelect = vi.fn();
  render(
    <AvatarEditor
      src={null}
      initials="AB"
      canEdit
      onSelect={onSelect}
      onDelete={vi.fn()}
      editLabel="Modifier ma photo"
      deleteLabel="Supprimer ma photo"
    />,
  );
  const input = document.querySelector<HTMLInputElement>(
    'input[name="avatar-file"]',
  )!;
  fireEvent.change(input, {
    target: { files: [new File(["raw"], "moi.webp", { type: "image/webp" })] },
  });
  return onSelect;
}

/** What the browser does once the picked file is decoded: a 400×200 landscape photo. */
function loadImage() {
  const img = screen
    .getByRole("group", { name: /^Cadrage de la photo/ })
    .querySelector("img")!;
  Object.defineProperty(img, "naturalWidth", { value: 400 });
  Object.defineProperty(img, "naturalHeight", { value: 200 });
  fireEvent.load(img);
}

describe("AvatarEditor", () => {
  it("fait recadrer la photo choisie avant de l'envoyer", async () => {
    const onSelect = setup();
    expect(
      screen.getByRole("dialog", { name: "Recadrer la photo" }),
    ).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();

    const confirm = screen.getByRole("button", {
      name: "Utiliser cette photo",
    });
    expect(confirm).toBeDisabled();
    loadImage();
    // Le curseur du Slider reste masqué tant que happy-dom ne le mesure pas : on vise son entrée.
    fireEvent.change(screen.getByLabelText("Zoom", { selector: "input" }), {
      target: { value: "2" },
    });
    fireEvent.click(confirm);

    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    const sent: File = onSelect.mock.calls[0][0];
    // Un WEBP repart en JPEG, carré, recadré au centre à zoom 2.
    expect(sent.name).toBe("moi.jpg");
    expect(sent.type).toBe("image/jpeg");
    expect(drawImage).toHaveBeenCalledWith(
      expect.anything(),
      150,
      50,
      100,
      100,
      0,
      0,
      100,
      100,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("n'envoie rien si on annule", () => {
    const onSelect = setup();
    loadImage();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("charge la photo par l'API et propose de la supprimer", async () => {
    const lireBlob = vi
      .spyOn(apiLong, "lireBlob")
      .mockResolvedValue(new Blob(["x"]));
    const onDelete = vi.fn();
    render(
      <AvatarEditor
        src="/members/m1/photo"
        initials="AB"
        canEdit
        onSelect={vi.fn()}
        onDelete={onDelete}
        editLabel="Modifier la photo"
        deleteLabel="Supprimer la photo"
      />,
    );
    await waitFor(() =>
      expect(lireBlob).toHaveBeenCalledWith(
        "/members/m1/photo",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(
      screen.getByRole("button", { name: "Modifier la photo" }),
    ).toBeInTheDocument();
    const corbeille = screen.getByRole("button", {
      name: "Supprimer la photo",
    });
    // Rouge dès qu'elle apparaît, pas le gris des corbeilles de liste.
    expect(corbeille).toHaveClass("text-destructive");
    expect(corbeille).not.toHaveClass("text-muted-foreground");
    // Fond opaque sur la photo : aucun fond translucide d'`outline` ni de `destructif`.
    for (const translucide of [
      "hover:bg-destructive/10",
      "dark:hover:bg-destructive/20",
      "dark:bg-input/30",
      "dark:hover:bg-input/50",
    ])
      expect(corbeille).not.toHaveClass(translucide);
    fireEvent.click(corbeille);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("sans droit de modification, n'affiche que la photo", () => {
    render(
      <AvatarEditor
        src={null}
        initials="AB"
        canEdit={false}
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        editLabel="Modifier la photo"
        deleteLabel="Supprimer la photo"
      />,
    );
    expect(screen.getByText("AB")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("dit quand l'image ne peut pas être lue", () => {
    setup();
    fireEvent.error(
      screen
        .getByRole("group", { name: /^Cadrage de la photo/ })
        .querySelector("img")!,
    );
    expect(
      screen.getByText("Impossible de lire cette image."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Utiliser cette photo" }),
    ).toBeDisabled();
  });
});
