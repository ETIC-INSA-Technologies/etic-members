/**
 * Formats propres à la page Serveur. Octets, durées et anciennetés viennent de
 * `@etic-insa/ui` (`formaterOctets`, `formaterDuree`, `formaterAnciennete`…).
 */

import { formaterDureeArrondie } from "@etic-insa/ui";

/** A 0–1 ratio as a rounded percentage ("87 %"), "—" when unknown. */
export function formatPct(ratio: number | null): string {
  return ratio === null ? "—" : `${Math.round(ratio * 100)} %`;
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
  return formatPct(load / cpuCount);
}

/** "dans 6 h", "dans 12 min" — le compte à rebours d'une échéance à venir. */
export function formatCountdown(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  if (seconds <= 60) return "imminente";
  return `dans ${formaterDureeArrondie(seconds)}`;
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
