import type { ReactNode } from "react";
import type { Tone } from "../utils/usageTone";

interface StatTileProps {
  label: string;
  /** Always text — a word (« À jour ») or a figure — never a badge. */
  value: ReactNode;
  hint?: ReactNode;
  /** A coloured dot and value when the state matters; `neutral` (default) for plain figures. */
  tone?: Tone;
}

/** One key figure of a summary row (server page). Every tile reads the same way: label,
 * value, context. */
export function StatTile({ label, value, hint, tone = "neutral" }: StatTileProps) {
  return (
    <div className="stat-tile">
      <div className="stat-label">{label}</div>
      <div className={`stat-value tone-${tone}`}>{value}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </div>
  );
}
