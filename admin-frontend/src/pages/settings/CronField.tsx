import { useState } from "react";
import { Field } from "../../components/Field";
import { SegmentedControl } from "../../components/SegmentedControl";
import { ChevronIcon } from "../../components/Icons";

/**
 * Common cadence presets offered instead of the raw CRON expression, each with the moment
 * it designates : « Quotidien » dit à quelle fréquence, pas quand — et c'est « quand » que
 * l'on vient vérifier. La phrase remplace donc `0 3 * * 0` en tête du dépliant.
 */
const CRON_PRESETS: { label: string; value: string; plain: string }[] = [
  { label: "Quotidien", value: "0 3 * * *", plain: "Tous les jours à 3 h (UTC)" },
  { label: "Hebdomadaire", value: "0 3 * * 0", plain: "Tous les dimanches à 3 h (UTC)" },
  { label: "Mensuel", value: "0 3 1 * *", plain: "Le 1er de chaque mois à 3 h (UTC)" },
];

function cronPreset(value: string): string | null {
  return CRON_PRESETS.find((preset) => preset.value === value.trim())?.value ?? null;
}

function cronPlain(value: string): string | null {
  return CRON_PRESETS.find((preset) => preset.value === value.trim())?.plain ?? null;
}

interface CronFieldProps {
  idPrefix: string;
  value: string;
  defaultValue: string;
  onChange: (value: string) => void;
}

/**
 * Cadence d'une sauvegarde : trois préréglages, et l'expression CRON brute repliée
 * derrière un dépliant.
 *
 * Presque tous les réglages tiennent dans un préréglage ; laisser l'expression et son
 * mode d'emploi (UTC, prise en compte différée) à l'écran en permanence, dans chacune
 * des deux cartes, noyait le reste de la page. Le dépliant s'ouvre d'office quand la
 * valeur enregistrée ne correspond à aucun préréglage : la cadence réelle reste alors
 * visible sans un clic.
 */
export function CronField({ idPrefix, value, defaultValue, onChange }: CronFieldProps) {
  // À l'ouverture seulement : si l'état suivait la valeur, taper une expression égale à
  // un préréglage refermerait le dépliant sous le curseur.
  const [openAdvanced] = useState(() => cronPreset(value) === null);

  return (
    <Field label="Cadence">
      <SegmentedControl
        ariaLabel="Cadence prédéfinie"
        value={cronPreset(value)}
        options={CRON_PRESETS}
        onChange={onChange}
      />
      <details className="form-more" open={openAdvanced || undefined}>
        <summary>
          <ChevronIcon size={14} className="form-more-chevron" />
          {cronPlain(value) ?? (
            <>
              Expression CRON : <span className="mono">{value.trim() || "—"}</span>
            </>
          )}
        </summary>
        <label className="sr-only" htmlFor={`${idPrefix}-input`}>
          Expression CRON
        </label>
        <input
          id={`${idPrefix}-input`}
          className="input-cron mono"
          placeholder="0 3 * * 0"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <p className="help-text">
          Interprétée en UTC, prise en compte au prochain cycle du service de sauvegarde.
          Défaut&nbsp;: <span className="mono">{defaultValue}</span>
        </p>
      </details>
    </Field>
  );
}
