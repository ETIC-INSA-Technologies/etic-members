/** French-locale formatting helpers for the server-management page. */

const BYTE_UNITS = ["o", "Ko", "Mo", "Go", "To"];

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes === 0) return "0 o";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1;
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: digits })} ${BYTE_UNITS[unit]}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const min = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} j ${h} h`;
  if (h > 0) return `${h} h ${min} min`;
  if (min > 0) return `${min} min`;
  return `${Math.floor(seconds)} s`;
}

/** "il y a 3 j", "il y a 2 h"… (rounded, for backup ages). */
export function formatAge(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ageSeconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (ageSeconds < 60) return "à l'instant";
  return `il y a ${formatDuration(ageSeconds)}`;
}

/** Largest unit only ("3 j", "18 h", "15 min") — l'ordre de grandeur, pas le chronométrage. */
function roughDuration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  if (d > 0) return `${d} j`;
  const h = Math.floor(seconds / 3600);
  if (h > 0) return `${h} h`;
  return `${Math.floor(seconds / 60)} min`;
}

/** Compact age — largest unit only, no "il y a" prefix ("3 j", "18 h", "15 min"). */
export function formatAgeShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ageSeconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (ageSeconds < 60) return "à l'instant";
  return roughDuration(ageSeconds);
}

/** "il y a 12 h" — l'ancienneté telle qu'on la dit à voix haute. */
export function formatAgeRough(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ageSeconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (ageSeconds < 60) return "à l'instant";
  return `il y a ${roughDuration(ageSeconds)}`;
}

/**
 * Load average expressed as a share of total CPU capacity: a load equal to the core
 * count means 100%. The Unix load average is not itself a percentage — dividing by the
 * number of cores turns it into "how busy the CPUs are overall".
 */
export function formatLoadPct(
  load: number | null | undefined,
  cpuCount: number | null | undefined,
): string {
  if (load === null || load === undefined || !cpuCount) return "—";
  return `${Math.round((load / cpuCount) * 100)} %`;
}

/** "dans 6 h", "dans 12 min" — le compte à rebours d'une échéance à venir. */
export function formatCountdown(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  if (seconds <= 60) return "imminente";
  return `dans ${roughDuration(seconds)}`;
}

const CRON_DAYS = [
  "dimanche",
  "lundi",
  "mardi",
  "mercredi",
  "jeudi",
  "vendredi",
  "samedi",
];

/**
 * Traduit les cadences courantes en français ("chaque jour à 03:00") : la page s'adresse à
 * un administrateur de l'association, pas à un administrateur système. Toute expression qui
 * sort de ces trois formes rend `null` — l'appelant retombe alors sur le CRON brut plutôt
 * que de risquer une paraphrase fausse.
 */
export function describeCron(cron: string): string | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, month, dow] = parts;
  if (!/^\d{1,2}$/.test(min) || !/^\d{1,2}$/.test(hour)) return null;
  const at = `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  if (month !== "*") return null;
  if (dom === "*" && dow === "*") return `chaque jour à ${at}`;
  if (dom === "*" && /^[0-6]$/.test(dow)) return `chaque ${CRON_DAYS[Number(dow)]} à ${at}`;
  if (dow === "*" && /^\d{1,2}$/.test(dom)) {
    const day = Number(dom) === 1 ? "1er" : dom;
    return `le ${day} de chaque mois à ${at}`;
  }
  return null;
}
