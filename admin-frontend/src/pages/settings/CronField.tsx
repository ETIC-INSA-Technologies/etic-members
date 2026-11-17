import { useState } from "react";
import {
  Disclosure,
  EmptyValue,
  FieldDescription,
  FieldLegend,
  FieldSet,
  Input,
  ResetButton,
  SegmentedControl,
} from "@etic-insa/ui";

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

const CRON_OPTIONS = CRON_PRESETS.map(({ label, value }) => ({ valeur: value, libelle: label }));

function findPreset(value: string) {
  return CRON_PRESETS.find((preset) => preset.value === value.trim());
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
  const [openAdvanced, setOpenAdvanced] = useState(() => findPreset(value) === undefined);
  const legendId = `${idPrefix}-legend`;
  const presetsId = `${idPrefix}-presets`;
  const preset = findPreset(value);
  const defaultPreset = findPreset(defaultValue);

  return (
    <FieldSet className="gap-2">
      <FieldLegend id={legendId} variant="label">
        Cadence
      </FieldLegend>
      <div className="flex items-center gap-1">
        <SegmentedControl
          id={presetsId}
          aria-labelledby={legendId}
          valeur={preset?.value ?? null}
          options={CRON_OPTIONS}
          onValeurChange={onChange}
        />
        {/* Le focus revient au préréglage rétabli (l'option choisie du groupe) ; un défaut
            hors préréglage ouvre l'expression et y met le focus. */}
        <ResetButton
          valeur={defaultPreset?.plain ?? defaultValue.trim()}
          libelleId={legendId}
          masque={value.trim() === defaultValue.trim()}
          cible={defaultPreset ? presetsId : `${idPrefix}-input`}
          onRetablir={() => {
            if (!defaultPreset) setOpenAdvanced(true);
            onChange(defaultValue);
          }}
        />
      </div>
      <Disclosure
        ouvert={openAdvanced}
        onOuvertChange={setOpenAdvanced}
        titre={
          preset?.plain ?? (
            <>
              Expression CRON :&nbsp;<span className="font-mono">{value.trim() || <EmptyValue />}</span>
            </>
          )
        }
        // La phrase de cadence peut être longue : elle passe à la ligne sur téléphone.
        classNameDeclencheur="self-start whitespace-normal text-left"
        classNameContenu="gap-2 pl-5"
      >
        <Input
          id={`${idPrefix}-input`}
          aria-label="Expression CRON"
          aria-describedby={`${idPrefix}-aide`}
          className="w-60 max-w-full font-mono"
          placeholder="0 3 * * 0"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <FieldDescription id={`${idPrefix}-aide`}>
          Interprétée en UTC, prise en compte au prochain cycle du service de sauvegarde.
        </FieldDescription>
      </Disclosure>
    </FieldSet>
  );
}
