import { useId } from "react";
import type { ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Card, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@etic-insa/ui";

interface SettingsSectionProps {
  titre: string;
  /** Ce que la section règle, en une ligne : affiché seulement section repliée. */
  resume?: ReactNode;
  /** Remplace le résumé d'une section repliée : une valeur à corriger y est cachée, et c'est
   *  elle qui bloque « Enregistrer ». */
  alerte?: string;
  ouvert: boolean;
  onOuvertChange: (ouvert: boolean) => void;
  children: ReactNode;
}

/** Durée et courbe communes au panneau, au résumé et au chevron : les trois bougent ensemble. */
const MOUVEMENT = "duration-200 ease-out motion-reduce:transition-none";

/**
 * Une section de la page des paramètres, repliable : son titre en en-tête cliquable et, repliée,
 * le résumé de ses valeurs dessous. À l'ouverture, le résumé se replie en fondu pendant que le
 * panneau se déplie : les champs prennent le relais de la même information, sans saut.
 *
 * Le survol ne teinte pas l'en-tête (un aplat coupait net la carte juste au-dessus des champs) :
 * c'est le chevron qui s'allume, dans sa pastille, et le titre qui s'affirme.
 *
 * Le panneau replié reste monté (`hiddenUntilFound`) : les saisies, leurs erreurs et le focus
 * des ↶ survivent au repli, et la recherche du navigateur (Ctrl+F) ouvre la section qui contient
 * le texte cherché.
 */
export function SettingsSection({
  titre,
  resume,
  alerte,
  ouvert,
  onOuvertChange,
  children,
}: SettingsSectionProps) {
  const id = useId();
  const titreId = `${id}-titre`;
  const ligneId = `${id}-ligne`;
  const ligne = alerte ?? resume;

  return (
    <Card className="gap-0 py-0">
      <Collapsible open={ouvert} onOpenChange={onOuvertChange}>
        <h2>
          {/* Le titre seul nomme le bouton ; le résumé, tant qu'il se voit, le décrit. */}
          <CollapsibleTrigger
            aria-labelledby={titreId}
            aria-describedby={ligne && !ouvert ? ligneId : undefined}
            className="group/section flex w-full cursor-pointer items-start gap-4 rounded-xl p-(--card-spacing) text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                id={titreId}
                className="font-heading text-base leading-7 font-medium text-foreground/90 transition-colors group-hover/section:text-foreground"
              >
                {titre}
              </span>
              {ligne ? (
                // Grille à une rangée qui passe de 1fr à 0fr : la hauteur du résumé s'anime
                // sans la connaître.
                <span
                  aria-hidden={ouvert || undefined}
                  className={`grid transition-[grid-template-rows,opacity] ${MOUVEMENT} ${
                    ouvert ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
                  }`}
                >
                  <span className="overflow-hidden">
                    <span
                      id={ligneId}
                      className={`block pt-0.5 text-sm ${
                        alerte ? "text-destructive" : "text-muted-foreground"
                      }`}
                    >
                      {ligne}
                    </span>
                  </span>
                </span>
              ) : null}
            </span>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors group-hover/section:bg-muted group-hover/section:text-foreground">
              <ChevronDownIcon
                aria-hidden
                className={`size-4 transition-transform ${MOUVEMENT} group-data-panel-open/section:rotate-180`}
              />
            </span>
          </CollapsibleTrigger>
        </h2>
        {/* La hauteur suit `--collapsible-panel-height` (mesurée par Base UI, rendue à `auto` une
            fois ouvert) ; le retrait est sur l'enfant : replié en `until-found`, le panneau
            garde sa boîte (`content-visibility: hidden`), donc son padding. */}
        <CollapsibleContent
          hiddenUntilFound
          className={`h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] ${MOUVEMENT} data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0`}
        >
          <div className="px-(--card-spacing) pb-(--card-spacing)">{children}</div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
