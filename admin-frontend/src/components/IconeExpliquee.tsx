import type { ReactNode } from "react";
import { Toggletip, cn } from "@etic-insa/ui";

/**
 * Icône expliquée par une bulle (`Toggletip` : l'allure de l'infobulle shadcn, ouverte
 * aussi au toucher et au focus clavier) : marqueur (cadenas, bouclier) ou « ? » qui explique
 * un libellé. Elle reste une image nommée pour les lecteurs d'écran : son nom porte
 * l'explication, que la bulle ne fait que répéter.
 */
export function IconeExpliquee({
  title,
  className,
  children,
}: {
  title: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <Toggletip
      explication={title}
      render={<span role="img" aria-label={title} />}
      texteLu=""
      className={cn("inline-flex shrink-0 rounded-sm", className)}
    >
      {children}
    </Toggletip>
  );
}
