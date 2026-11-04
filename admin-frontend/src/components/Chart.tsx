import type { ComponentProps, ReactElement } from "react";
import { ResponsiveContainer } from "recharts";
import { cn } from "@etic-insa/ui";

/**
 * Conteneur d'un graphique recharts, sur le modèle du `ChartContainer` des Charts de
 * shadcn (réduit à ce que l'admin utilise ; à remplacer par celui d'`@etic-insa/ui` s'il
 * en offre un) : le graphique prend la taille du conteneur, et les textes et traits de
 * recharts prennent les couleurs du thème (clair comme sombre) au lieu de ses gris fixes.
 * La taille vient de `className` (`h-48 w-full`, `aspect-square h-36`…).
 */
export function ChartContainer({
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "children"> & { children: ReactElement }) {
  return (
    <div
      data-slot="chart"
      className={cn(
        "flex justify-center text-xs",
        "[&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground",
        "[&_.recharts-surface]:outline-hidden [&_.recharts-wrapper]:outline-hidden",
        "[&_.recharts-curve.recharts-tooltip-cursor]:stroke-border",
        className,
      )}
      {...props}
    >
      {/* `initialDimension` : une taille non nulle avant la première mesure, sans quoi
          recharts avertit dans la console (et dans les tests, où rien ne se mesure). */}
      <ResponsiveContainer initialDimension={{ width: 1, height: 1 }}>{children}</ResponsiveContainer>
    </div>
  );
}
