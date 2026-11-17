import { useEffect, useMemo, useState } from "react";
import type { ComponentProps, FormEvent, ReactElement } from "react";
import { useBlocker } from "react-router-dom";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import {
  Button,
  ErrorBanner,
  FieldError,
  FieldLegend,
  FieldSet,
  FormField,
  Input,
  PageContainer,
  PageHeader,
  QueryErrorBanner,
  ResetButton,
  SaveBar,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  UnitInput,
  UnsavedChangesDialog,
  formaterOctets,
  lireNombre,
  retablirDefautsMasque,
  useUnsavedChangesGuard,
} from "@etic-insa/ui";
import type { AppSettingsValues } from "../../types/api";
import { BackupSubsection, BackupTable, RESUME_SAUVEGARDES } from "./BackupSubsection";
import { CronField } from "./CronField";
import { SettingsSection } from "./SettingsSection";
import { SettingsSkeleton } from "./SettingsSkeleton";
import { RequirePermission } from "../../components/RequirePermission";
import { getCurrentMandateYear } from "../../utils/mandateYear";

const PAGE_SUBTITLE =
  "Appliqués sans redémarrage. Les valeurs par défaut sont celles de la configuration du serveur.";

const MONTHS = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

function parseMmdd(value: string): { month: number; day: number } {
  const [mm, dd] = value.split("-");
  return { month: Number(mm) || 1, day: Number(dd) || 1 };
}

const MONTH_ITEMS = MONTHS.map((name, i) => ({ value: String(i + 1), label: name }));

function formatMmdd(month: number, day: number): string {
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** « 1er avril », « 15 avril ». */
function formatMmddLabel(value: string): string {
  const { month, day } = parseMmdd(value);
  return `${day === 1 ? "1er" : day} ${MONTHS[month - 1] ?? ""}`.trim();
}

export type Section = "sauvegardes" | "envois" | "mandat";

/** Les saisies de chaque section : une section repliée signale celle qui est refusée. */
const SECTION_FIELDS: Record<Section, NumericKey[]> = {
  sauvegardes: ["db_backup_max_count", "media_backup_max_count"],
  envois: ["max_photo_size_bytes", "max_membership_form_size_bytes", "max_request_body_bytes"],
  mandat: ["changeover_day", "mandate_start_year"],
};

const SECTIONS = Object.keys(SECTION_FIELDS) as Section[];

/** Les sauvegardes s'ouvrent dépliées ; les deux autres sections se lisent à leur résumé. */
const SECTIONS_INITIALES: Record<Section, boolean> = {
  sauvegardes: true,
  envois: false,
  mandat: false,
};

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

type CronKey = "db_backup_cron" | "media_backup_cron";

/** Tous les champs de la page : les saisies chiffrées et les deux cadences. */
type Field = NumericKey | CronKey;

const FIELDS: readonly Field[] = [
  "db_backup_cron",
  "media_backup_cron",
  ...SECTIONS.flatMap((section) => SECTION_FIELDS[section]),
];

/** Le réglage enregistré derrière un champ : le jour de changement est dans la date. */
function settingOf(field: Field): keyof AppSettingsValues {
  return field === "changeover_day" ? "mandate_changeover" : field;
}

function isCronField(field: Field): field is CronKey {
  return field === "db_backup_cron" || field === "media_backup_cron";
}

type Errors = Partial<Record<NumericKey, string>>;

const INTEGER_RE = /^\d+$/;
const DECIMAL_RE = /^\d*[.,]?\d+$/;

/** Une taille saisie en Mo, en octets : virgule ou point décimal (`lireNombre`). Seulement
 *  pour une saisie déjà validée par `sizeError`. */
function sizeBytes(raw: string): number {
  return mbToBytes(lireNombre(raw) ?? 0);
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
  // Format strict (chiffres, une virgule ou un point) : `lireNombre` admettrait aussi un signe
  // et des espaces (« 1 0 » lu 10).
  if (!DECIMAL_RE.test(value)) return "Entrez un nombre (ex. 5 ou 5,5).";
  if (sizeBytes(value) < MIN_SIZE_BYTES) return "La taille minimale est 1 Ko.";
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
    const body = sizeBytes(drafts.max_request_body_bytes);
    const largestFile = Math.max(
      sizeBytes(drafts.max_photo_size_bytes),
      sizeBytes(drafts.max_membership_form_size_bytes),
    );
    if (body < largestFile) {
      errors.max_request_body_bytes =
        "Doit être supérieur ou égal au plus grand plafond par fichier.";
    }
  }

  return errors;
}

/** Mêmes valeurs, quel que soit l'ordre des clés (les défauts du serveur n'ont pas forcément
 *  celui des valeurs). */
function sameValues(a: AppSettingsValues, b: AppSettingsValues): boolean {
  return (Object.keys(a) as (keyof AppSettingsValues)[]).every((key) => a[key] === b[key]);
}

type NumericInputProps = Omit<ComponentProps<typeof Input>, "value" | "onChange"> & {
  value: string;
  onChange: (raw: string) => void;
};

/**
 * A plain text box for a number: no spinner, no stepping, validated by this page. Passes the
 * attributes `FormField` sets (`id`, `aria-*`) through to the input.
 */
function NumericInput({ value, onChange, inputMode = "numeric", ...props }: NumericInputProps) {
  return (
    <Input
      {...props}
      type="text"
      inputMode={inputMode}
      autoComplete="off"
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
  const [ouverts, setOuverts] = useState<Record<Section, boolean>>(SECTIONS_INITIALES);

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
  const dirty = serverValues !== null && form !== null && !sameValues(form, serverValues);

  // La fermeture de l'onglet comme une navigation interne (un clic dans le menu, retenu par
  // `useBlocker`, d'où le routeur « data » dans App.tsx).
  const blocker = useBlocker(useUnsavedChangesGuard(dirty));

  const toutOuvert = SECTIONS.every((cle) => ouverts[cle]);
  // Le même en-tête pendant le chargement : rien ne saute à l'arrivée des données.
  const enTete = (
    <PageHeader
      titre="Paramètres"
      description={PAGE_SUBTITLE}
      actions={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() =>
            setOuverts(
              Object.fromEntries(SECTIONS.map((cle) => [cle, !toutOuvert])) as Record<
                Section,
                boolean
              >,
            )
          }
        >
          {toutOuvert ? "Tout replier" : "Tout déplier"}
        </Button>
      }
    />
  );

  if (settingsQuery.isLoading || !form || !drafts || !settingsQuery.data || !serverValues) {
    return (
      <PageContainer largeur="lg">
        {settingsQuery.isError ? (
          <>
            <PageHeader titre="Paramètres" description={PAGE_SUBTITLE} />
            <QueryErrorBanner requete={settingsQuery} />
          </>
        ) : (
          <>
            {enTete}
            <SettingsSkeleton ouverts={ouverts} />
          </>
        )}
      </PageContainer>
    );
  }

  /** Ouverture d'une section, et son alerte : une saisie refusée qu'elle cache repliée. */
  const section = (cle: Section) => ({
    ouvert: ouverts[cle],
    onOuvertChange: (ouvert: boolean) => setOuverts((prev) => ({ ...prev, [cle]: ouvert })),
    alerte: SECTION_FIELDS[cle].some((key) => errors[key])
      ? "Une valeur est à corriger."
      : undefined,
  });

  const defaults = settingsQuery.data.defaults;
  // Les défauts écrits comme ils s'affichent dans les champs (Mo pour les tailles, jour du
  // mois pour la date) : c'est cette forme-là qu'on compare à la saisie et qu'on restaure.
  const defaultDrafts = draftsFrom(defaults);
  const defaultMonth = parseMmdd(defaults.mandate_changeover).month;

  function atDefault(key: NumericKey): boolean {
    // La date de changement se règle avec deux contrôles : elle n'est à son défaut que si
    // le mois l'est aussi.
    if (key === "changeover_day") {
      return (
        drafts!.changeover_day.trim() === defaultDrafts.changeover_day && month === defaultMonth
      );
    }
    return drafts![key].trim() === defaultDrafts[key];
  }

  function resetToDefault(key: NumericKey) {
    if (key === "changeover_day") {
      setDrafts((prev) => (prev ? { ...prev, changeover_day: defaultDrafts.changeover_day } : prev));
      set("mandate_changeover", defaults.mandate_changeover);
      return;
    }
    setDraft(key, defaultDrafts[key]);
  }

  /** Le ↶ d'un champ (`action` de son `FormField`), masqué tant qu'il vaut son défaut. Le
   *  focus revient au champ rétabli (`ResetButton`). */
  function resetButton(key: NumericKey, valeur: string | number) {
    return (
      <ResetButton
        valeur={String(valeur)}
        masque={atDefault(key)}
        onRetablir={() => resetToDefault(key)}
      />
    );
  }

  /** « Annuler » : retour aux valeurs enregistrées, saisies refusées comprises. */
  const cancel = () => {
    // L'erreur d'un enregistrement raté portait sur la saisie qu'on abandonne.
    updateMutation.reset();
    setForm(serverValues);
    setDrafts(draftsFrom(serverValues));
  };

  /** ↶ général : tous les champs à leur défaut, sans rien enregistrer. */
  const resetAll = () => {
    forgetSaved();
    setForm({ ...serverValues, ...defaults });
    setDrafts(defaultDrafts);
  };

  // Le ↶ général n'a rien à faire si la saisie vaut déjà tous les défauts, ni si l'enregistré
  // les vaut (« Annuler » y revient alors, et le ↶ ferait passer l'écran pour enregistré).
  const resetAllHidden = retablirDefautsMasque(
    FIELDS,
    (field) =>
      isCronField(field)
        ? // Même comparaison que le ↶ de `CronField`.
          form[field].trim() === defaults[field].trim()
        : atDefault(field),
    (field) => serverValues[settingOf(field)] === defaults[settingOf(field)],
  );

  /** Une saisie après un enregistrement efface « Enregistré », même si elle revient aux valeurs
   *  enregistrées. */
  function forgetSaved() {
    if (updateMutation.isSuccess) updateMutation.reset();
  }

  function set<K extends keyof AppSettingsValues>(key: K, value: AppSettingsValues[K]) {
    forgetSaved();
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  /** Record what was typed, and promote it into `form` only once it is valid. */
  function setDraft(key: NumericKey, raw: string) {
    forgetSaved();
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
        if (!sizeError(raw)) set(key, sizeBytes(raw));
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
      },
    });
  }

  const anneeEnCours = getCurrentMandateYear(new Date(), form.mandate_changeover);

  return (
    <PageContainer largeur="lg">
      <form className="flex flex-col gap-6" onSubmit={handleSubmit} noValidate>
        {enTete}

        <ErrorBanner erreur={updateMutation.error} />

        <div className="flex flex-col gap-3">
          {/* Un tableau, une ligne par sauvegarde : elles se règlent de la même façon, les
              champs se comparent en colonne. Le résumé dit ce que fait la section, pas ses
              valeurs : elle s'ouvre dépliée, le tableau les montre. */}
          <SettingsSection
            titre="Sauvegardes"
            resume={RESUME_SAUVEGARDES}
            {...section("sauvegardes")}
          >
            <BackupTable>
              <BackupSubsection titre="Base de données" note="comptes, droits, mandats, journal…">
                <CronField
                  idPrefix="db-cron"
                  value={form.db_backup_cron}
                  defaultValue={defaults.db_backup_cron}
                  onChange={(v) => set("db_backup_cron", v)}
                />
                <FormField
                  id="db-max"
                  libelle="Copies conservées"
                  erreur={errors.db_backup_max_count}
                  action={resetButton("db_backup_max_count", defaults.db_backup_max_count)}
                >
                  <NumericInput
                    className="max-w-24"
                    value={drafts.db_backup_max_count}
                    onChange={(raw) => setDraft("db_backup_max_count", raw)}
                  />
                </FormField>
              </BackupSubsection>

              <BackupSubsection titre="Médias" note="photos de profil, bulletins d'adhésion">
                <CronField
                  idPrefix="media-cron"
                  value={form.media_backup_cron}
                  defaultValue={defaults.media_backup_cron}
                  onChange={(v) => set("media_backup_cron", v)}
                />
                <FormField
                  id="media-max"
                  libelle="Copies conservées"
                  erreur={errors.media_backup_max_count}
                  action={resetButton("media_backup_max_count", defaults.media_backup_max_count)}
                >
                  <NumericInput
                    className="max-w-24"
                    value={drafts.media_backup_max_count}
                    onChange={(raw) => setDraft("media_backup_max_count", raw)}
                  />
                </FormField>
              </BackupSubsection>
            </BackupTable>
          </SettingsSection>

          {/* Les trois plafonds se lisent ensemble : le global encadre les deux autres. */}
          <SettingsSection
            titre="Taille maximale des envois"
            // Les tailles comme les champs les écrivent (Mo, deux décimales au plus).
            resume={`Photo ${drafts.max_photo_size_bytes} Mo · Bulletin ${
              drafts.max_membership_form_size_bytes
            } Mo · Requête ${drafts.max_request_body_bytes} Mo`}
            {...section("envois")}
          >
            <div className="grid gap-5 sm:grid-cols-3">
              <SizeField
                id="max-photo"
                label="Photo de profil"
                value={drafts.max_photo_size_bytes}
                error={errors.max_photo_size_bytes}
                action={resetButton(
                  "max_photo_size_bytes",
                  formaterOctets(defaults.max_photo_size_bytes),
                )}
                onChange={(raw) => setDraft("max_photo_size_bytes", raw)}
              />
              <SizeField
                id="max-form"
                label="Bulletin d'adhésion (PDF)"
                value={drafts.max_membership_form_size_bytes}
                error={errors.max_membership_form_size_bytes}
                action={resetButton(
                  "max_membership_form_size_bytes",
                  formaterOctets(defaults.max_membership_form_size_bytes),
                )}
                onChange={(raw) => setDraft("max_membership_form_size_bytes", raw)}
              />
              <SizeField
                id="max-body"
                label="Plafond global d'une requête"
                value={drafts.max_request_body_bytes}
                error={errors.max_request_body_bytes}
                action={resetButton(
                  "max_request_body_bytes",
                  formaterOctets(defaults.max_request_body_bytes),
                )}
                onChange={(raw) => setDraft("max_request_body_bytes", raw)}
              />
            </div>
          </SettingsSection>

          <SettingsSection
            titre="Mandat"
            resume={`Bascule le ${formatMmddLabel(form.mandate_changeover)} · premier mandat ${
              form.mandate_start_year
            }`}
            {...section("mandat")}
          >
            {/* Les colonnes des envois, au-dessus : la date, la première année, puis l'année en
                cours, lue et non saisie (libellé estompé, pas de champ). Deux colonnes sur
                tablette, empilées sur téléphone. */}
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                {/* Deux contrôles pour une date : un groupe nommé par sa légende, chaque contrôle
                    nommé à part (Jour, Mois), le ↶ à leur droite et l'erreur sous les deux. Hors
                    d'un `FormField`, le ↶ dit lui-même quel libellé citer et qui reprend le
                    focus. */}
                <FieldSet className="gap-2">
                  <FieldLegend id="changeover-legend" variant="label">
                    Date de changement de mandat
                  </FieldLegend>
                  <div className="flex items-center gap-2">
                    <NumericInput
                      id="changeover-day"
                      aria-label="Jour"
                      className="w-16"
                      value={drafts.changeover_day}
                      aria-invalid={errors.changeover_day ? true : undefined}
                      aria-describedby={errors.changeover_day ? "changeover-error" : undefined}
                      onChange={(raw) => setDraft("changeover_day", raw)}
                    />
                    <Select
                      items={MONTH_ITEMS}
                      value={String(month)}
                      onValueChange={(value) => setMonth(Number(value))}
                    >
                      <SelectTrigger aria-label="Mois" className="w-36">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MONTH_ITEMS.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <ResetButton
                      valeur={formatMmddLabel(defaults.mandate_changeover)}
                      masque={atDefault("changeover_day")}
                      libelleId="changeover-legend"
                      cible="changeover-day"
                      onRetablir={() => resetToDefault("changeover_day")}
                    />
                  </div>
                  {errors.changeover_day ? (
                    <FieldError id="changeover-error">{errors.changeover_day}</FieldError>
                  ) : null}
                </FieldSet>
              </div>
              <div>
                <FormField
                  id="mandate-start-year"
                  libelle="Première année de mandat"
                  erreur={errors.mandate_start_year}
                  action={resetButton("mandate_start_year", defaults.mandate_start_year)}
                >
                  <NumericInput
                    className="max-w-24"
                    value={drafts.mandate_start_year}
                    onChange={(raw) => setDraft("mandate_start_year", raw)}
                  />
                </FormField>
              </div>
              {/* Ce que la date produit, plutôt qu'une phrase qui explique la règle : elle suit
                  la saisie et se vérifie d'un coup d'œil. */}
              <div className="flex flex-col gap-2">
                <span className="text-sm leading-snug text-muted-foreground">
                  Année de mandat en cours
                </span>
                <strong className="flex h-8 items-center text-sm font-semibold">
                  {anneeEnCours}
                </strong>
              </div>
            </div>
          </SettingsSection>
        </div>

        <SaveBar
          collante
          modifie={dirty}
          enCours={updateMutation.isPending}
          desactive={!dirty || hasErrors}
          enregistre={updateMutation.isSuccess && !dirty}
          onAnnuler={dirty ? cancel : undefined}
          retablirDefauts={{ onRetablir: resetAll, masque: resetAllHidden }}
        />
      </form>

      <UnsavedChangesDialog
        blocage={blocker}
        description="Les paramètres modifiés ne sont pas enregistrés. Si vous quittez la page, ils seront perdus."
      />
    </PageContainer>
  );
}

interface SizeFieldProps {
  id: string;
  label: string;
  value: string; // draft, in MiB
  error?: string;
  /** Le ↶ du champ. */
  action: ReactElement;
  onChange: (raw: string) => void;
}

function SizeField({ id, label, value, error, action, onChange }: SizeFieldProps) {
  return (
    <FormField id={id} libelle={label} erreur={error} action={action}>
      <UnitInput
        unite="Mo"
        className="max-w-36"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </FormField>
  );
}
