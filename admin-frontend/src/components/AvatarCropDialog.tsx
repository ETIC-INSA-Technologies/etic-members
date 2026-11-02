import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ErrorBanner,
  Slider,
  fermerSaufEnCours,
} from "@etic-insa/ui";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  OUTPUT_SIZE,
  imageStyle,
  initialCrop,
  moveBy,
  sourceRect,
  zoomTo,
} from "../utils/avatarCrop";
import type { CropState, ImageSize } from "../utils/avatarCrop";
import { AVATAR_SIZE } from "./Avatar";

interface AvatarCropDialogProps {
  file: File;
  /** Receives the cropped square, ready to upload in place of the picked file. */
  onConfirm: (cropped: File) => void;
  onCancel: () => void;
}

interface Framing {
  image: ImageSize;
  crop: CropState;
}

/** One arrow key press moves the image by this share of the circle's diameter. */
const KEY_STEP = 0.02;
const KEY_MOVES: Record<string, [number, number]> = {
  ArrowLeft: [-KEY_STEP, 0],
  ArrowRight: [KEY_STEP, 0],
  ArrowUp: [0, -KEY_STEP],
  ArrowDown: [0, KEY_STEP],
};
/** `=` is `+` without Shift on most layouts. */
const KEY_ZOOMS: Record<string, number> = { "+": 0.1, "=": 0.1, "-": -0.1 };
/** Zoom change per pixel of wheel scroll, on a logarithmic scale. */
const WHEEL_SPEED = 0.0015;

/**
 * Lets the user frame a freshly picked photo before it is uploaded: the circle shows what
 * the avatar will keep, the rest of the image stays visible but greyed out. Drag (or arrow
 * keys) to move, slider (or wheel, `+`/`-`) to zoom. Small previews at the sizes the app
 * actually uses show the result as it will look.
 *
 * The export is a square: `Avatar` draws it in a circle with `object-fit: cover`, so the
 * square's inscribed circle is exactly the circle the user framed.
 */
export function AvatarCropDialog({ file, onConfirm, onCancel }: AvatarCropDialogProps) {
  const [url, setUrl] = useState<string | null>(null);
  // Null until the image is decoded: its size is needed to place it at all.
  const [framing, setFraming] = useState<Framing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const cropBoxRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  /** `side`: the crop square's width in px, read once per drag. */
  const drag = useRef<{ pointerId: number; x: number; y: number; side: number } | null>(null);
  const loaded = framing !== null;

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  function update(change: (image: ImageSize, crop: CropState) => CropState) {
    setFraming((current) => current && { ...current, crop: change(current.image, current.crop) });
  }

  // The wheel listener must be non-passive to keep the page (or the dialog) from scrolling
  // while zooming, which React's `onWheel` cannot guarantee.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !loaded) return;
    function onWheel(event: WheelEvent) {
      // A horizontal swipe is not a zoom.
      if (event.deltaY === 0) return;
      event.preventDefault();
      // Proportional to the scroll distance: a mouse notch (~100 px) zooms by ~16 %, while
      // the stream of tiny events from a trackpad or a pinch stays smooth.
      const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
      const factor = Math.exp(-pixels * WHEEL_SPEED);
      update((image, crop) => zoomTo(image, crop, crop.zoom * factor));
    }
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [loaded]);

  function onLoad() {
    const img = imgRef.current;
    if (!img || !img.naturalWidth || !img.naturalHeight) return;
    const image = { width: img.naturalWidth, height: img.naturalHeight };
    setFraming({ image, crop: initialCrop(image) });
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const box = cropBoxRef.current;
    // Primary button only: a right click opens the context menu, not a drag.
    if (!loaded || !box || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      side: box.getBoundingClientRect().width || 1,
    };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.pointerId !== event.pointerId) return;
    // The crop square is the unit: a drag across its whole width moves the image by 1.
    const dx = (event.clientX - start.x) / start.side;
    const dy = (event.clientY - start.y) / start.side;
    drag.current = { ...start, x: event.clientX, y: event.clientY };
    update((image, crop) => moveBy(image, crop, dx, dy));
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Leave browser and system shortcuts alone (Ctrl+- zooms the page, Alt+← goes back).
    if (!loaded || event.ctrlKey || event.metaKey || event.altKey) return;
    const move = KEY_MOVES[event.key];
    const zoom = KEY_ZOOMS[event.key];
    if (!move && !zoom) return;
    event.preventDefault();
    update((image, crop) =>
      move ? moveBy(image, crop, ...move) : zoomTo(image, crop, crop.zoom + zoom),
    );
  }

  async function confirm() {
    const img = imgRef.current;
    if (!img || !framing) return;
    setExporting(true);
    setError(null);
    try {
      onConfirm(await exportCrop(img, framing, file));
    } catch (e) {
      setError(e);
      setExporting(false);
    }
  }

  const style = framing ? imageStyle(framing.image, framing.crop) : undefined;

  // Ouvert dès son montage : l'appelant le monte quand une photo est choisie. Rendu dans un
  // autre dialogue (complétion du profil), il en devient le dialogue imbriqué de Base UI :
  // Échap ne ferme que lui.
  return (
    <Dialog open onOpenChange={fermerSaufEnCours(exporting, onCancel)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Recadrer la photo</DialogTitle>
        </DialogHeader>
        <ErrorBanner erreur={error} />
        <div
          ref={stageRef}
          // Le cercle du milieu est le cercle inscrit du carré recadré ; le reste de l'image est
          // grisé par l'ombre étendue du masque, rognée par la scène. Les positions dans le
          // carré sont des pourcentages de son côté (voir `utils/avatarCrop.ts`).
          className="relative mx-auto aspect-square w-full max-w-80 cursor-grab touch-none overflow-hidden rounded-lg bg-muted select-none outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:cursor-grabbing"
          tabIndex={0}
          role="group"
          aria-label="Cadrage de la photo : faites glisser ou utilisez les flèches pour déplacer, + et - pour zoomer"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
        >
          <div ref={cropBoxRef} className="absolute inset-[10%]">
            {url ? (
              <img
                ref={imgRef}
                className={CROP_IMG}
                src={url}
                alt=""
                draggable={false}
                style={style ?? { visibility: "hidden" }}
                onLoad={onLoad}
                onError={() => setError(new Error("Impossible de lire cette image."))}
              />
            ) : null}
            <span
              className="pointer-events-none absolute inset-0 rounded-full border-2 border-white/90 shadow-[0_0_0_9999px_rgba(10,12,16,0.6)]"
              aria-hidden="true"
            />
          </div>
        </div>

        <div className="mx-auto flex w-full max-w-80 items-center gap-3">
          {/* Le nom va au curseur par `aria-label` (relayé par le Slider) : le texte visible
              n'est là que pour l'œil. */}
          <span aria-hidden="true">Zoom</span>
          <Slider
            aria-label="Zoom"
            className="flex-1"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.01}
            value={framing?.crop.zoom ?? MIN_ZOOM}
            disabled={!loaded}
            onValueChange={(value) => {
              const zoom = Array.isArray(value) ? value[0] : value;
              update((image, crop) => zoomTo(image, crop, zoom));
            }}
          />
        </div>

        <div className="flex items-center justify-center gap-3">
          <span className="text-muted-foreground">Aperçu</span>
          {[AVATAR_SIZE, 32].map((size) => (
            <span
              key={size}
              className="relative shrink-0 overflow-hidden rounded-full border bg-muted"
              style={{ width: size, height: size }}
            >
              {url && style ? <img className={CROP_IMG} src={url} alt="" style={style} /> : null}
            </span>
          ))}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={exporting} focusableWhenDisabled>
            Annuler
          </Button>
          <Button onClick={confirm} enCours={exporting} disabled={!loaded}>
            Utiliser cette photo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** L'image placée par `imageStyle` (position et taille en %) : ni plafond de largeur (celui
 *  du preflight de Tailwind la rognerait), ni clic (le glisser revient à la scène). */
const CROP_IMG = "pointer-events-none absolute max-w-none";

/**
 * Draws the framed square on a canvas. A PNG stays a PNG (it may be transparent); anything
 * else becomes a JPEG, far lighter for a photo. The file keeps its name, extension adjusted.
 */
async function exportCrop(
  img: HTMLImageElement,
  { image, crop }: Framing,
  original: File,
): Promise<File> {
  const { sx, sy, side } = sourceRect(image, crop);
  // Never upscale a small crop: it would only weigh more without gaining any detail.
  const size = Math.max(1, Math.min(OUTPUT_SIZE, Math.round(side)));
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Recadrage impossible dans ce navigateur.");
  const type = original.type === "image/png" ? "image/png" : "image/jpeg";
  if (type === "image/jpeg") {
    // JPEG has no alpha: a transparent WEBP would otherwise turn black.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size, size);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
  if (!blob) throw new Error("Recadrage impossible dans ce navigateur.");
  const base = original.name.replace(/\.[^.]*$/, "") || "photo";
  return new File([blob], `${base}.${type === "image/png" ? "png" : "jpg"}`, { type });
}
