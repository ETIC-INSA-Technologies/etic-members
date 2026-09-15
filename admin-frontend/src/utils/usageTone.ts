/** How alarming a value is, shared by the server page's tiles, meters and CPU load. */
export type Tone = "ok" | "warn" | "danger" | "neutral";

/** Tone of a used/total ratio: warning from 80 %, danger from 90 %. One threshold pair for
 * memory, disk and CPU load (they used to disagree: 60/85 % for meters, 70/90 % for load). */
export function usageTone(ratio: number | null | undefined): Tone {
  if (ratio === null || ratio === undefined || Number.isNaN(ratio)) return "neutral";
  if (ratio >= 0.9) return "danger";
  if (ratio >= 0.8) return "warn";
  return "ok";
}
