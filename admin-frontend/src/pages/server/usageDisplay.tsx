import type { ReactNode } from "react";
import type { StatusTon } from "@etic-insa/ui";
import { CircleHelpIcon } from "lucide-react";
import { IconeExpliquee } from "../../components/IconeExpliquee";
import type { Tone } from "../../utils/usageTone";

/*
 * Ce que l'onglet Métriques et ses graphiques partagent, hors de `ResourceCharts` : ce
 * module-là, avec recharts, n'est chargé qu'à l'ouverture de l'onglet.
 */

/** Ce que dit un taux d'occupation : ton (badge, jauge, point d'attention s'il est
 * « warning » ou « destructive »), couleur du texte, état en toutes lettres (masculin,
 * féminin). Seuils : `usageTone`. */
export const TONE: Record<Tone, { ton: StatusTon; texte: string; etat?: [string, string] }> = {
  ok: { ton: "success", texte: "text-foreground", etat: ["Normal", "Normale"] },
  neutral: { ton: "neutral", texte: "text-muted-foreground" },
  warn: { ton: "warning", texte: "text-warning", etat: ["Élevé", "Élevée"] },
  danger: { ton: "destructive", texte: "text-destructive", etat: ["Critique", "Critique"] },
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
