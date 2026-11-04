/** How alarming a value is, shared by the server page's tiles, meters and CPU load. */
export type Tone = "ok" | "warn" | "danger" | "neutral";

/** Used/total ratios from which a value is "warn" or "danger" — the single source for the
 * badges, the attention points and the threshold line of the CPU chart. */
export const USAGE_THRESHOLDS = { warn: 0.8, danger: 0.9 } as const;

/** Tone of a used/total ratio: warning from 80 %, danger from 90 %. One threshold pair for
 * memory, disk and CPU load (they used to disagree: 60/85 % for meters, 70/90 % for load). */
export function usageTone(ratio: number | null | undefined): Tone {
  if (ratio === null || ratio === undefined || Number.isNaN(ratio)) return "neutral";
  if (ratio >= USAGE_THRESHOLDS.danger) return "danger";
  if (ratio >= USAGE_THRESHOLDS.warn) return "warn";
  return "ok";
}
