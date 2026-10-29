import { describe, expect, it } from "vitest";

import { MAX_ZOOM, clampCrop, initialCrop, moveBy, sourceRect, zoomTo } from "./avatarCrop";

const LANDSCAPE = { width: 400, height: 200 };
const PORTRAIT = { width: 300, height: 600 };

describe("avatarCrop", () => {
  it("centre l'image en couvrant juste le carré", () => {
    expect(initialCrop(LANDSCAPE)).toEqual({ zoom: 1, x: -0.5, y: 0 });
    expect(initialCrop(PORTRAIT)).toEqual({ zoom: 1, x: 0, y: -0.5 });
    // Le carré montre le milieu de l'image, sur toute sa hauteur.
    const rect = sourceRect(LANDSCAPE, initialCrop(LANDSCAPE));
    expect([rect.sx, rect.side]).toEqual([100, 200]);
    expect(rect.sy).toBeCloseTo(0);
  });

  it("ne laisse jamais de bande vide dans le cercle", () => {
    const start = initialCrop(LANDSCAPE);
    expect(moveBy(LANDSCAPE, start, 5, 5)).toEqual({ zoom: 1, x: 0, y: 0 });
    expect(moveBy(LANDSCAPE, start, -5, -5)).toEqual({ zoom: 1, x: -1, y: 0 });
  });

  it("borne le zoom", () => {
    expect(clampCrop(LANDSCAPE, { zoom: 0.2, x: 0, y: 0 }).zoom).toBe(1);
    expect(zoomTo(LANDSCAPE, initialCrop(LANDSCAPE), 99).zoom).toBe(MAX_ZOOM);
  });

  it("zoome autour du centre du cercle", () => {
    const zoomed = zoomTo(PORTRAIT, initialCrop(PORTRAIT), 2);
    // Toujours le centre de l'image, sur une zone deux fois plus petite.
    expect(sourceRect(PORTRAIT, zoomed)).toEqual({ sx: 75, sy: 225, side: 150 });
  });

  it("dézoomer près d'un bord ramène l'image pour qu'elle couvre le carré", () => {
    const corner = moveBy(PORTRAIT, zoomTo(PORTRAIT, initialCrop(PORTRAIT), 3), 10, 10);
    expect(corner).toEqual({ zoom: 3, x: 0, y: 0 });
    expect(zoomTo(PORTRAIT, corner, 1)).toEqual({ zoom: 1, x: 0, y: 0 });
  });
});
