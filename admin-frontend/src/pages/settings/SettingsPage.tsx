import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useBlocker } from "react-router-dom";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import type { AppSettingsValues } from "../../types/api";
import { PageHeader } from "../../components/PageHeader";
import { SectionCard } from "../../components/SectionCard";
import { SegmentedControl } from "../../components/SegmentedControl";
import { Field } from "../../components/Field";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBanner } from "../../components/ErrorBanner";
import { RequirePermission } from "../../components/RequirePermission";
import { formatBytes } from "../server/format";
import { CheckIcon } from "../../components/Icons";
import { SkeletonCard } from "../../components/Skeleton";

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

/** Days in `month` (1-12). Uses a leap year, matching the backend's `date(2000, m, d)`. */
function daysInMonth(month: number): number {
  return new Date(2000, month, 0).getDate();
}

const BYTES_PER_MB = 1024 * 1024;
const MIN_SIZE_BYTES = 1024; // mirrors the backend's `_MIN_BYTE_SIZE`
// Mirror `app.core.constants.MIN_MANDATE_YEAR` / `MAX_MANDATE_YEAR`.
const MIN_MANDATE_YEAR = 2000;
const MAX_MANDATE_YEAR = 2100;

/** Sizes are stored in bytes but edited in MiB — the unit admins actually think in. */
function bytesToMb(bytes: number): number {
  // Trim floating-point noise so 5242880 renders as "5", not "4.999999".
  return Math.round((bytes / BYTES_PER_MB) * 100) / 100;
}

function mbToBytes(mb: number): number {
  return Math.round(mb * BYTES_PER_MB);
}

//
// Every numeric setting is a free-text field (`type="text"`), so nothing can nudge a
// value: no spinner buttons, no mouse wheel, no arrow keys. In exchange the browser
// validates nothing, so each field is parsed and checked here, and an invalid draft
// blocks the save instead of being silently coerced (`Number("")` is 0, `Number("4abc")`
// is NaN — both would otherwise be sent to the API).

type NumericKey =
  | "db_backup_max_count"
  | "media_backup_max_count"
  | "mandate_start_year"
  | "changeover_day"
  | "max_photo_size_bytes"
  | "max_membership_form_size_bytes"
  | "max_request_body_bytes";

type Drafts = Record<NumericKey, string>;
type Errors = Partial<Record<NumericKey, string>>;

const INTEGER_RE = /^\d+$/;
const DECIMAL_RE = /^\d*[.,]?\d+$/;

/** Accepts the French decimal comma as well as the dot. */
function parseDecimal(raw: string): number {
  return Number(raw.trim().replace(",", "."));
}

function integerError(raw: string, min: number, max?: number): string | undefined {
  const value = raw.trim();
  if (value === "") return "Valeur requise.";
  if (!INTEGER_RE.test(value)) return "Entrez un nombre entier.";
  const n = Number(value);
  if (n < min) return `La valeur minimale est ${min}.`;
  if (max !== undefined && n > max) return `La valeur maximale est ${max}.`;
  return undefined;
}

function sizeError(raw: string): string | undefined {
  const value = raw.trim();
  if (value === "") return "Valeur requise.";
  if (!DECIMAL_RE.test(value)) return "Entrez un nombre (ex. 5 ou 5,5).";
  if (mbToBytes(parseDecimal(value)) < MIN_SIZE_BYTES) return "La taille minimale est 1 Kio.";
  return undefined;
}

function draftsFrom(values: AppSettingsValues): Drafts {
  return {
    db_backup_max_count: String(values.db_backup_max_count),
    media_backup_max_count: String(values.media_backup_max_count),
    mandate_start_year: String(values.mandate_start_year),
    changeover_day: String(parseMmdd(values.mandate_changeover).day),
    max_photo_size_bytes: String(bytesToMb(values.max_photo_size_bytes)),
    max_membership_form_size_bytes: String(bytesToMb(values.max_membership_form_size_bytes)),
    max_request_body_bytes: String(bytesToMb(values.max_request_body_bytes)),
  };
}

/** Per-field rules + the cross-field rule the backend also enforces. */
function validateDrafts(drafts: Drafts, month: number): Errors {
  const errors: Errors = {
    db_backup_max_count: integerError(drafts.db_backup_max_count, 1),
    media_backup_max_count: integerError(drafts.media_backup_max_count, 1),
    mandate_start_year: integerError(drafts.mandate_start_year, MIN_MANDATE_YEAR, MAX_MANDATE_YEAR),
    changeover_day: integerError(drafts.changeover_day, 1, daysInMonth(month)),
    max_photo_size_bytes: sizeError(drafts.max_photo_size_bytes),
    max_membership_form_size_bytes: sizeError(drafts.max_membership_form_size_bytes),
    max_request_body_bytes: sizeError(drafts.max_request_body_bytes),
  };

  // A per-file cap above the global body cap would make every such upload 413 — the
  // middleware runs first. Surface it here rather than after a round-trip.
  const sizeKeys = [
    "max_photo_size_bytes",
    "max_membership_form_size_bytes",
    "max_request_body_bytes",
  ] as const;
  if (sizeKeys.every((key) => !errors[key])) {
    const body = mbToBytes(parseDecimal(drafts.max_request_body_bytes));
    const largestFile = Math.max(
      mbToBytes(parseDecimal(drafts.max_photo_size_bytes)),
      mbToBytes(parseDecimal(drafts.max_membership_form_size_bytes)),
    );
    if (body < largestFile) {
      errors.max_request_body_bytes =
        "Doit être supérieur ou égal au plus grand plafond par fichier.";
    }
  }

  return errors;
}

/** "Défaut : <value>" hint line, with the value emphasised in monospace. */
function DefaultHint({ children }: { children: ReactNode }) {
  return (
    <>
      Défaut&nbsp;: <span className="mono">{children}</span>
    </>
  );
}

/** A field's help line: the validation error when there is one, the hint otherwise. */
function FieldHelp({ error, children }: { error?: string; children: ReactNode }) {
  if (error) return <span className="field-error">{error}</span>;
  return <>{children}</>;
}

interface NumericInputProps {
  id: string;
  className: string;
  value: string;
  error?: string;
  onChange: (raw: string) => void;
  /** "numeric" for integers, "decimal" for sizes — drives the mobile keypad. */
  inputMode?: "numeric" | "decimal";
}

/** A plain text box for a number: no spinner, no stepping, validated by this page. */
function NumericInput({
  id,
  className,
  value,
  error,
  onChange,
  inputMode = "numeric",
}: NumericInputProps) {
  return (
    <input
      id={id}
      className={className}
      type="text"
      inputMode={inputMode}
      autoComplete="off"
      aria-invalid={error ? true : undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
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

  // Local editable copy, hydrated from the server value once loaded. `form` holds the
  // canonical (typed) values; `drafts` holds exactly what the user typed.
  const [form, setForm] = useState<AppSettingsValues | null>(null);
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [saved, setSaved] = useState(false);

  const serverValues: AppSettingsValues | null = useMemo(() => {
    if (!settingsQuery.data) return null;
    const { defaults: _defaults, ...values } = settingsQuery.data;
    return values;
  }, [settingsQuery.data]);

  useEffect(() => {
    if (serverValues && form === null) {
      setForm(serverValues);
      setDrafts(draftsFrom(serverValues));
    }
  }, [serverValues, form]);

  const month = form ? parseMmdd(form.mandate_changeover).month : 1;
  const errors = useMemo(
    () => (drafts ? validateDrafts(drafts, month) : {}),
    [drafts, month],
  );
  const hasErrors = Object.values(errors).some(Boolean);

  // Le formulaire savait déjà qu'il était modifié — il pilote le bouton « Enregistrer » — mais
  // ne le disait à personne : quitter la page ou fermer l'onglet emportait la saisie sans un mot.
  const dirty = serverValues !== null && JSON.stringify(form) !== JSON.stringify(serverValues);

  useEffect(() => {
    if (!dirty) return;
    function beforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  // `beforeunload` ne couvre que la fermeture de l'onglet : une navigation interne (un clic dans
  // le menu) ne le déclenche pas. C'est `useBlocker` qui la retient — d'où le routeur « data »
  // dans App.tsx, seul à le fournir.
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        dirty && currentLocation.pathname !== nextLocation.pathname,
      [dirty],
    ),
  );

  if (settingsQuery.isLoading || !form || !drafts || !settingsQuery.data) {
    return (
      <div className="page settings-form">
        <PageHeader title="Paramètres" subtitle="Réglages conservés en base et appliqués sans redémarrage ; les valeurs par défaut viennent du .env." />
        {settingsQuery.isError ? (
          <ErrorBanner error={settingsQuery.error} />
        ) : (
          <div className="settings-grid">
            <SkeletonCard lines={4} />
            <SkeletonCard lines={4} />
          </div>
        )}
      </div>
    );
  }

  const defaults = settingsQuery.data.defaults;

  function set<K extends keyof AppSettingsValues>(key: K, value: AppSettingsValues[K]) {
    setSaved(false);
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  /** Record what was typed, and promote it into `form` only once it is valid. */
  function setDraft(key: NumericKey, raw: string) {
    setSaved(false);
    setDrafts((prev) => (prev ? { ...prev, [key]: raw } : prev));

    switch (key) {
      case "db_backup_max_count":
      case "media_backup_max_count":
        if (!integerError(raw, 1)) set(key, Number(raw.trim()));
        break;
      case "mandate_start_year":
        if (!integerError(raw, MIN_MANDATE_YEAR, MAX_MANDATE_YEAR)) set(key, Number(raw.trim()));
        break;
      case "changeover_day":
        if (!integerError(raw, 1, daysInMonth(month)))
          set("mandate_changeover", formatMmdd(month, Number(raw.trim())));
        break;
      default:
        if (!sizeError(raw)) set(key, mbToBytes(parseDecimal(raw)));
    }
  }

  /** Changing the month can strand an out-of-range day (e.g. 31 février): clamp it. */
  function setMonth(nextMonth: number) {
    const typedDay = Number(drafts!.changeover_day.trim()) || 1;
    const day = Math.min(Math.max(typedDay, 1), daysInMonth(nextMonth));
    setDrafts((prev) => (prev ? { ...prev, changeover_day: String(day) } : prev));
    set("mandate_changeover", formatMmdd(nextMonth, day));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form || hasErrors) return;
    updateMutation.mutate(form, {
      onSuccess: (data) => {
        const { defaults: _d, ...values } = data;
        setForm(values);
        setDrafts(draftsFrom(values));
        setSaved(true);
      },
    });
  }

  return (
    <form className="page settings-form" onSubmit={handleSubmit}>
      <PageHeader
        title="Paramètres"
        subtitle="Réglages conservés en base et appliqués sans redémarrage ; les valeurs par défaut viennent du .env."
      />

      {updateMutation.isError ? <ErrorBanner error={updateMutation.error} /> : null}

      <div className="settings-grid">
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
                <FieldHelp error={errors.db_backup_max_count}>
                  Nombre de dumps à conserver.{" "}
                  <DefaultHint>{defaults.db_backup_max_count}</DefaultHint>
                </FieldHelp>
              }
            >
              <NumericInput
                id="db-max"
                className="input-count"
                value={drafts.db_backup_max_count}
                error={errors.db_backup_max_count}
                onChange={(raw) => setDraft("db_backup_max_count", raw)}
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
                <FieldHelp error={errors.media_backup_max_count}>
                  Nombre de snapshots à conserver.{" "}
                  <DefaultHint>{defaults.media_backup_max_count}</DefaultHint>
                </FieldHelp>
              }
            >
              <NumericInput
                id="media-max"
                className="input-count"
                value={drafts.media_backup_max_count}
                error={errors.media_backup_max_count}
                onChange={(raw) => setDraft("media_backup_max_count", raw)}
              />
            </Field>
          </div>
        </SectionCard>

        <SectionCard title="Mandat">
          <div className="field-row">
            <Field
              label="Date de changement de mandat"
              help={
                <FieldHelp error={errors.changeover_day}>
                  Jour marquant la séparation entre deux mandats.{" "}
                  <DefaultHint>{formatMmddLabel(defaults.mandate_changeover)}</DefaultHint>
                </FieldHelp>
              }
            >
              <div className="control-row">
                <label className="sr-only" htmlFor="changeover-day">
                  Jour
                </label>
                <NumericInput
                  id="changeover-day"
                  className="input-day"
                  value={drafts.changeover_day}
                  error={errors.changeover_day}
                  onChange={(raw) => setDraft("changeover_day", raw)}
                />
                <label className="sr-only" htmlFor="changeover-month">
                  Mois
                </label>
                <select
                  id="changeover-month"
                  name="changeover-month"
                  value={month}
                  onChange={(e) => setMonth(Number(e.target.value))}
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
                <FieldHelp error={errors.mandate_start_year}>
                  Première année proposée dans le menu « année de mandat » (ex. 2010 pour{" "}
                  <span className="mono">2010-2011</span>).{" "}
                  <DefaultHint>{defaults.mandate_start_year}</DefaultHint>
                </FieldHelp>
              }
            >
              <NumericInput
                id="mandate-start-year"
                className="input-count"
                value={drafts.mandate_start_year}
                error={errors.mandate_start_year}
                onChange={(raw) => setDraft("mandate_start_year", raw)}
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
              value={drafts.max_photo_size_bytes}
              error={errors.max_photo_size_bytes}
              defaultValue={defaults.max_photo_size_bytes}
              onChange={(raw) => setDraft("max_photo_size_bytes", raw)}
            />
            <SizeField
              id="max-form"
              label="Bulletin d'adhésion (PDF)"
              help="Taille maximale d'un bulletin d'adhésion."
              value={drafts.max_membership_form_size_bytes}
              error={errors.max_membership_form_size_bytes}
              defaultValue={defaults.max_membership_form_size_bytes}
              onChange={(raw) => setDraft("max_membership_form_size_bytes", raw)}
            />
          </div>
          <SizeField
            id="max-body"
            label="Plafond global d'une requête"
            help="S'applique à tout corps de requête, avant même la vérification par fichier : il doit donc rester supérieur ou égal aux deux plafonds ci-dessus."
            value={drafts.max_request_body_bytes}
            error={errors.max_request_body_bytes}
            defaultValue={defaults.max_request_body_bytes}
            onChange={(raw) => setDraft("max_request_body_bytes", raw)}
          />
        </SectionCard>
      </div>

      <div className="form-actions-bar">
        {saved && !dirty ? <span className="settings-saved">
            <CheckIcon size={14} />
            Enregistré
          </span> : null}
        <Button
          type="submit"
          variant="primary"
          disabled={!dirty || hasErrors || updateMutation.isPending}
        >
          {updateMutation.isPending ? "Enregistrement…" : "Enregistrer"}
        </Button>
      </div>

      {blocker.state === "blocked" ? (
        <ConfirmDialog
          title="Modifications non enregistrées"
          confirmLabel="Quitter sans enregistrer"
          message="Les paramètres modifiés ne sont pas enregistrés. Si vous quittez la page, ils seront perdus."
          onConfirm={() => blocker.proceed()}
          onCancel={() => blocker.reset()}
        />
      ) : null}
    </form>
  );
}

interface SizeFieldProps {
  id: string;
  label: string;
  help: string;
  value: string; // draft, in MiB
  error?: string;
  defaultValue: number; // bytes
  onChange: (raw: string) => void;
}

function SizeField({ id, label, help, value, error, defaultValue, onChange }: SizeFieldProps) {
  return (
    <Field
      label={label}
      htmlFor={id}
      help={
        <FieldHelp error={error}>
          {help} <DefaultHint>{formatBytes(defaultValue)}</DefaultHint>
        </FieldHelp>
      }
    >
      <div className="control-row">
        <NumericInput
          id={id}
          className="input-size"
          inputMode="decimal"
          value={value}
          error={error}
          onChange={onChange}
        />
        <span className="input-suffix">Mo</span>
      </div>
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
          Expression CRON (avancé), interprétée en UTC. Prise en compte au prochain cycle du
          service de sauvegarde. <DefaultHint>{defaultValue}</DefaultHint>
        </>
      }
    >
      <div className="cron-presets">
        <SegmentedControl
          ariaLabel="Cadence prédéfinie"
          value={CRON_PRESETS.find((preset) => preset.value === value.trim())?.value ?? null}
          options={CRON_PRESETS}
          onChange={onChange}
        />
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
