import type { ReactNode } from "react";
import type { StatusTon } from "@etic-insa/ui";
import { CircleHelpIcon } from "lucide-react";
import { IconeExpliquee } from "../../components/IconeExpliquee";
import type { Tone } from "../../utils/usageTone";
import type { Level } from "./VerdictPanel";

/*
 * Ce que l'onglet Métriques et ses graphiques partagent, hors de `ResourceCharts` : ce
 * module-là, avec recharts, n'est chargé qu'à l'ouverture de l'onglet.
 */

/** Ce que dit un taux d'occupation : point d'attention ou non, couleur (badge, texte,
 * tracé), état en toutes lettres (masculin, féminin). Seuils : `usageTone`. */
export const TONE: Record<
  Tone,
  { level: Level; ton: StatusTon; texte: string; trace: string; etat?: [string, string] }
> = {
  ok: {
    level: "ok",
    ton: "success",
    texte: "text-foreground",
    trace: "var(--color-success)",
    etat: ["Normal", "Normale"],
  },
  neutral: {
    level: "ok",
    ton: "neutral",
    texte: "text-muted-foreground",
    trace: "var(--color-muted-foreground)",
  },
  warn: {
    level: "warn",
    ton: "warning",
    texte: "text-warning",
    trace: "var(--color-warning)",
    etat: ["Élevé", "Élevée"],
  },
  danger: {
    level: "down",
    ton: "destructive",
    texte: "text-destructive",
    trace: "var(--color-destructive)",
    etat: ["Critique", "Critique"],
  },
};

/** Libellé suivi d'un « ? » qui l'explique (bulle au survol, au clic, au toucher, au
 * focus). Le « ? » est frère du libellé : il ne s'ajoute pas au nom de ce qu'il nomme. */
export function Explained({ children, explication }: { children: ReactNode; explication: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {children}
      <IconeExpliquee
        title={explication}
        className="rounded-full text-muted-foreground hover:text-foreground"
      >
        <CircleHelpIcon className="size-3.5" aria-hidden />
      </IconeExpliquee>
    </span>
  );
}
