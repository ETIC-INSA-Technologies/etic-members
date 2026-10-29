import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AvatarEditor } from "./AvatarEditor";

/**
 * jsdom decodes no image and has no canvas: the object URL, the image's natural size and the
 * canvas export are stubbed, which is enough to drive the dialog's flow end to end.
 */
const drawImage = vi.fn();

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:photo");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
    fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (callback, type) {
    callback(new Blob(["x"], { type }));
  });
});

afterEach(() => {
  cleanup();
  // Assigned, not spied (jsdom has neither): `restoreAllMocks` would not take them back.
  delete (URL as { createObjectURL?: unknown }).createObjectURL;
  delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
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
  const input = document.querySelector<HTMLInputElement>('input[name="avatar-file"]')!;
  fireEvent.change(input, {
    target: { files: [new File(["raw"], "moi.webp", { type: "image/webp" })] },
  });
  return onSelect;
}

/** What the browser does once the picked file is decoded: a 400×200 landscape photo. */
function loadImage() {
  const img = screen.getByRole("dialog").querySelector<HTMLImageElement>(".avatar-crop-stage img")!;
  Object.defineProperty(img, "naturalWidth", { value: 400 });
  Object.defineProperty(img, "naturalHeight", { value: 200 });
  fireEvent.load(img);
}

describe("AvatarEditor", () => {
  it("fait recadrer la photo choisie avant de l'envoyer", async () => {
    const onSelect = setup();
    expect(screen.getByRole("dialog", { name: "Recadrer la photo" })).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();

    const confirm = screen.getByRole("button", { name: "Utiliser cette photo" });
    expect(confirm).toBeDisabled();
    loadImage();
    fireEvent.change(screen.getByLabelText("Zoom"), { target: { value: "2" } });
    fireEvent.click(confirm);

    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    const sent: File = onSelect.mock.calls[0][0];
    // Un WEBP repart en JPEG, carré, recadré au centre à zoom 2.
    expect(sent.name).toBe("moi.jpg");
    expect(sent.type).toBe("image/jpeg");
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 150, 50, 100, 100, 0, 0, 100, 100);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("n'envoie rien si on annule", () => {
    const onSelect = setup();
    loadImage();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("dit quand l'image ne peut pas être lue", () => {
    setup();
    fireEvent.error(screen.getByRole("dialog").querySelector(".avatar-crop-stage img")!);
    expect(screen.getByText("Impossible de lire cette image.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Utiliser cette photo" })).toBeDisabled();
  });
});
