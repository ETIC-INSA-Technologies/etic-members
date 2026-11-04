import type { ReactNode } from "react";
import { Card, cn } from "@etic-insa/ui";
import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/** État d'ensemble d'un onglet : tout va bien, à surveiller, en panne. */
export type Level = "ok" | "warn" | "down";

/** Par état : son signe ; la bordure du panneau ; la pastille du signe ; la couleur du
 * texte. La couleur porte l'état, le signe le redit pour qui ne la voit pas. */
const LEVEL: Record<Level, { icon: LucideIcon; panel: string; mark: string; text: string }> = {
  ok: {
    icon: CheckIcon,
    panel: "ring-success/35",
    mark: "bg-success/10 text-success",
    text: "text-success",
  },
  warn: {
    icon: TriangleAlertIcon,
    panel: "ring-warning/40",
    mark: "bg-warning/10 text-warning",
    text: "text-warning",
  },
  down: {
    icon: XIcon,
    panel: "ring-destructive/40",
    mark: "bg-destructive/10 text-destructive",
    text: "text-destructive",
  },
};

/** Le signe d'un état, dans sa couleur, pour une ligne qui le porte (décoratif). */
export function LevelIcon({ level, className }: { level: Level; className?: string }) {
  const Icon = LEVEL[level].icon;
  return <Icon aria-hidden="true" className={cn("shrink-0", LEVEL[level].text, className)} />;
}

/**
 * Le verdict d'un onglet de la page Serveur, lu d'un coup d'œil : un signe coloré, une
 * phrase, son détail, et au besoin l'action qui y répond.
 */
export function VerdictPanel({
  level,
  title,
  detail,
  action,
}: {
  level: Level;
  title: string;
  detail?: ReactNode;
  action?: ReactNode;
}) {
  const Icon = LEVEL[level].icon;
  return (
    <Card className={cn("flex-row flex-wrap items-center gap-3.5 px-4 py-3.5", LEVEL[level].panel)}>
      <span
        aria-hidden="true"
        className={cn("grid size-9 shrink-0 place-items-center rounded-full", LEVEL[level].mark)}
      >
        <Icon className="size-4.5" />
      </span>
      <div className="min-w-48 flex-1">
        <p className="text-base font-semibold">{title}</p>
        {detail ? <div className="mt-0.5 text-xs text-muted-foreground">{detail}</div> : null}
      </div>
      {action}
    </Card>
  );
}
