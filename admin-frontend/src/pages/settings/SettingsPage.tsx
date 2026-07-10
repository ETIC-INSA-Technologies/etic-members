import { useEffect, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import type { AppSettingsValues } from "../../types/api";
import { PageHeader } from "../../components/PageHeader";
import { SectionCard } from "../../components/SectionCard";
import { Field } from "../../components/Field";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { RequirePermission } from "../../components/RequirePermission";
import { formatBytes } from "../server/format";

// Common cadence presets offered next to the free CRON field.
const CRON_PRESETS: { label: string; value: string }[] = [
  { label: "Quotidien", value: "0 3 * * *" },
  { label: "Hebdomadaire", value: "0 3 * * 0" },
  { label: "Mensuel", value: "0 3 1 * *" },
];

const MONTHS = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

function parseMmdd(value: string): { month: number; day: number } {
  const [mm, dd] = value.split("-");
  return { month: Number(mm) || 1, day: Number(dd) || 1 };
}

function formatMmdd(month: number, day: number): string {
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function formatMmddLabel(value: string): string {
  const { month, day } = parseMmdd(value);
  return `${day} ${MONTHS[month - 1] ?? ""}`.trim();
}

/** "Défaut : <value>" hint line, with the value emphasised in monospace. */
function DefaultHint({ children }: { children: ReactNode }) {
  return (
    <>
      Défaut&nbsp;: <span className="mono">{children}</span>
    </>
  );
}

export function SettingsPage() {
  return (
    <RequirePermission anyOf={["eticmembers.settings.manage"]}>
      <SettingsPageContent />
    </RequirePermission>
  );
}

function SettingsPageContent() {
  const settingsQuery = useSettings();
  const updateMutation = useUpdateSettings();

  // Local editable copy, hydrated from the server value once loaded.
  const [form, setForm] = useState<AppSettingsValues | null>(null);
  const [saved, setSaved] = useState(false);

  const serverValues: AppSettingsValues | null = useMemo(() => {
    if (!settingsQuery.data) return null;
    const { defaults: _defaults, ...values } = settingsQuery.data;
    return values;
  }, [settingsQuery.data]);

  useEffect(() => {
    if (serverValues && form === null) setForm(serverValues);
  }, [serverValues, form]);

  if (settingsQuery.isLoading || !form || !settingsQuery.data) {
    return (
      <div className="page page-narrow">
        <PageHeader title="Paramètres" subtitle="Configuration de l'application." />
        {settingsQuery.isError ? <ErrorBanner error={settingsQuery.error} /> : <Loading />}
      </div>
    );
  }

  const defaults = settingsQuery.data.defaults;
  const dirty = serverValues !== null && JSON.stringify(form) !== JSON.stringify(serverValues);

  function set<K extends keyof AppSettingsValues>(key: K, value: AppSettingsValues[K]) {
    setSaved(false);
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    updateMutation.mutate(form, {
      onSuccess: (data) => {
        const { defaults: _d, ...values } = data;
        setForm(values);
        setSaved(true);
      },
    });
  }

  const changeover = parseMmdd(form.mandate_changeover);

  return (
    <form className="page page-narrow" onSubmit={handleSubmit}>
      <PageHeader
        title="Paramètres"
        subtitle="Réglages conservés en base et appliqués sans redémarrage. La valeur par défaut de chaque champ provient du .env."
      />

      {updateMutation.isError ? <ErrorBanner error={updateMutation.error} /> : null}

      <SectionCard title="Sauvegardes — Base de données">
        <div className="field-row">
          <CronField
            idPrefix="db-cron"
            value={form.db_backup_cron}
            defaultValue={defaults.db_backup_cron}
            onChange={(v) => set("db_backup_cron", v)}
          />
          <Field
            label="Sauvegardes conservées"
            htmlFor="db-max"
            help={
              <>
                Nombre de dumps à conserver.{" "}
                <DefaultHint>{defaults.db_backup_max_count}</DefaultHint>
              </>
            }
          >
            <input
              id="db-max"
              className="input-count"
              type="number"
              min={1}
              value={form.db_backup_max_count}
              onChange={(e) => set("db_backup_max_count", Number(e.target.value))}
            />
          </Field>
        </div>
      </SectionCard>

      <SectionCard title="Sauvegardes — Médias (photos & PDF d'adhésion)">
        <div className="field-row">
          <CronField
            idPrefix="media-cron"
            value={form.media_backup_cron}
            defaultValue={defaults.media_backup_cron}
            onChange={(v) => set("media_backup_cron", v)}
          />
          <Field
            label="Sauvegardes conservées"
            htmlFor="media-max"
            help={
              <>
                Nombre de snapshots à conserver.{" "}
                <DefaultHint>{defaults.media_backup_max_count}</DefaultHint>
              </>
            }
          >
            <input
              id="media-max"
              className="input-count"
              type="number"
              min={1}
              value={form.media_backup_max_count}
              onChange={(e) => set("media_backup_max_count", Number(e.target.value))}
            />
          </Field>
        </div>
      </SectionCard>

      <SectionCard title="Mandat">
        <div className="field-row">
          <Field
            label="Date de changement de mandat"
            help={
              <>
                Jour marquant la séparation entre deux mandats.{" "}
                <DefaultHint>{formatMmddLabel(defaults.mandate_changeover)}</DefaultHint>
              </>
            }
          >
            <div className="control-row">
              <label className="sr-only" htmlFor="changeover-day">
                Jour
              </label>
              <input
                id="changeover-day"
                className="input-day"
                type="number"
                name="changeover-day"
                min={1}
                max={31}
                value={changeover.day}
                onChange={(e) =>
                  set(
                    "mandate_changeover",
                    formatMmdd(changeover.month, Math.min(31, Math.max(1, Number(e.target.value) || 1))),
                  )
                }
              />
              <label className="sr-only" htmlFor="changeover-month">
                Mois
              </label>
              <select
                id="changeover-month"
                name="changeover-month"
                value={changeover.month}
                onChange={(e) => set("mandate_changeover", formatMmdd(Number(e.target.value), changeover.day))}
              >
                {MONTHS.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          </Field>
          <Field
            label="Première année de mandat"
            htmlFor="mandate-start-year"
            help={
              <>
                Première année proposée dans le menu « année de mandat » (ex. 2010 →{" "}
                <span className="mono">2010-2011</span>).{" "}
                <DefaultHint>{defaults.mandate_start_year}</DefaultHint>
              </>
            }
          >
            <input
              id="mandate-start-year"
              className="input-count"
              type="number"
              min={1900}
              max={2999}
              value={form.mandate_start_year}
              onChange={(e) => set("mandate_start_year", Number(e.target.value))}
            />
          </Field>
        </div>
      </SectionCard>

      <SectionCard title="Fichiers — Taille maximale des envois">
        <div className="field-row">
          <SizeField
            id="max-photo"
            label="Photo de profil"
            help="Taille maximale d'une photo de profil."
            value={form.max_photo_size_bytes}
            defaultValue={defaults.max_photo_size_bytes}
            onChange={(v) => set("max_photo_size_bytes", v)}
          />
          <SizeField
            id="max-form"
            label="Bulletin d'adhésion (PDF)"
            help="Taille maximale d'un bulletin d'adhésion."
            value={form.max_membership_form_size_bytes}
            defaultValue={defaults.max_membership_form_size_bytes}
            onChange={(v) => set("max_membership_form_size_bytes", v)}
          />
        </div>
        <Field
          label="Plafond global d'une requête"
          htmlFor="max-body"
          help={
            <>
              S'applique à tout corps de requête, avant même la vérification par fichier : il doit
              donc rester supérieur ou égal aux deux plafonds ci-dessus.{" "}
              <DefaultHint>{formatBytes(defaults.max_request_body_bytes)}</DefaultHint>
            </>
          }
        >
          <MegabyteInput
            id="max-body"
            value={form.max_request_body_bytes}
            onChange={(v) => set("max_request_body_bytes", v)}
          />
        </Field>
      </SectionCard>

      <div className="form-actions-bar">
        {saved && !dirty ? <span className="settings-saved">✓ Enregistré</span> : null}
        <Button type="submit" variant="primary" disabled={!dirty || updateMutation.isPending}>
          {updateMutation.isPending ? "Enregistrement…" : "Enregistrer"}
        </Button>
      </div>
    </form>
  );
}

const BYTES_PER_MB = 1024 * 1024;

/** Sizes are stored in bytes but edited in MiB — the unit admins actually think in. */
function bytesToMb(bytes: number): number {
  // Trim floating-point noise so 5242880 renders as "5", not "4.999999".
  return Math.round((bytes / BYTES_PER_MB) * 100) / 100;
}

function mbToBytes(mb: number): number {
  return Math.round(mb * BYTES_PER_MB);
}

interface MegabyteInputProps {
  id: string;
  value: number; // bytes
  onChange: (bytes: number) => void;
}

/** Number input expressed in MiB, with the unit as a suffix; emits bytes.
 *
 * Sizes are free-form, so this field is typed rather than stepped: `.input-size` hides
 * the spinner buttons, and `step="any"` lifts the browser's step constraint. Without it
 * the browser only accepts values on the `min + n * step` grid — a plain "4" would be
 * rejected ("les deux valeurs les plus proches sont 3.6 et 4.1"). */
function MegabyteInput({ id, value, onChange }: MegabyteInputProps) {
  return (
    <div className="control-row">
      <input
        id={id}
        className="input-size"
        type="number"
        min={0.1}
        step="any"
        value={bytesToMb(value)}
        onChange={(e) => onChange(mbToBytes(Number(e.target.value)))}
      />
      <span className="input-suffix">Mo</span>
    </div>
  );
}

interface SizeFieldProps {
  id: string;
  label: string;
  help: string;
  value: number; // bytes
  defaultValue: number; // bytes
  onChange: (bytes: number) => void;
}

function SizeField({ id, label, help, value, defaultValue, onChange }: SizeFieldProps) {
  return (
    <Field
      label={label}
      htmlFor={id}
      help={
        <>
          {help} <DefaultHint>{formatBytes(defaultValue)}</DefaultHint>
        </>
      }
    >
      <MegabyteInput id={id} value={value} onChange={onChange} />
    </Field>
  );
}

interface CronFieldProps {
  idPrefix: string;
  value: string;
  defaultValue: string;
  onChange: (value: string) => void;
}

function CronField({ idPrefix, value, defaultValue, onChange }: CronFieldProps) {
  return (
    <Field
      label="Cadence"
      htmlFor={`${idPrefix}-input`}
      help={
        <>
          Expression CRON, interprétée en UTC. Prise en compte au prochain cycle du service de
          sauvegarde. <DefaultHint>{defaultValue}</DefaultHint>
        </>
      }
    >
      <div className="cron-presets">
        {CRON_PRESETS.map((preset) => (
          <Button
            key={preset.value}
            size="sm"
            variant={value.trim() === preset.value ? "primary" : "default"}
            onClick={() => onChange(preset.value)}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      <input
        id={`${idPrefix}-input`}
        className="input-cron mono"
        placeholder="0 3 * * 0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}
