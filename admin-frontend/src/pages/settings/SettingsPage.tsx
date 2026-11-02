import { useCallback, useEffect, useMemo, useState } from "react";
import type { ComponentProps, FormEvent, ReactNode } from "react";
import { useBlocker } from "react-router-dom";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import {
  ErrorBanner,
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
  FormField,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
  PageContainer,
  PageHeader,
  QueryErrorBanner,
  SaveBar,
  SectionCard,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SkeletonCard,
  UnsavedChangesDialog,
  formaterOctets,
  useUnsavedChangesWarning,
} from "@etic-insa/ui";
import type { AppSettingsValues } from "../../types/api";
import { CronField } from "./CronField";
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

/** Identifiant du champ de chaque réglage (focus après « Rétablir »). */
const FIELD_IDS: Record<NumericKey, string> = {
  db_backup_max_count: "db-max",
  media_backup_max_count: "media-max",
  mandate_start_year: "mandate-start-year",
  changeover_day: "changeover-day",
  max_photo_size_bytes: "max-photo",
  max_membership_form_size_bytes: "max-form",
  max_request_body_bytes: "max-body",
};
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
  if (mbToBytes(parseDecimal(value)) < MIN_SIZE_BYTES) return "La taille minimale est 1 Ko.";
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

/**
 * Retour à la valeur par défaut d'un champ, en ligne d'aide sous le champ.
 *
 * Remplace la ligne « Défaut : <valeur> » qui s'affichait sous chacun des six réglages :
 * cette valeur n'intéresse qu'au moment où l'on s'en écarte, et la connaître sans pouvoir
 * y revenir d'un geste n'aidait personne. Rien ne s'affiche tant que le champ vaut son
 * défaut — la page ne porte donc plus aucune de ces lignes dans son état courant. Une valeur
 * refusée garde l'action à côté de son erreur : c'est justement le moment où revenir au
 * défaut rend service.
 */
function DefaultHint({ children, onReset }: { children: ReactNode; onReset: () => void }) {
  return (
    <button
      type="button"
      className="cursor-pointer text-primary-text underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
      onClick={onReset}
    >
      Rétablir {children}
    </button>
  );
}

/**
 * Erreur et retour au défaut sous un champ. `FormField` met l'aide avant l'erreur : l'action
 * « Rétablir » passe donc après le message quand il y en a un, pour que l'erreur suive le champ.
 */
function helpProps(error: string | undefined, action: ReactNode) {
  return error
    ? { erreur: <>{error}{action ? <> {action}</> : null}</> }
    : { description: action };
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

  useUnsavedChangesWarning(dirty);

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
      <PageContainer largeur="xl">
        <PageHeader titre="Paramètres" description={PAGE_SUBTITLE} />
        {settingsQuery.isError ? (
          <QueryErrorBanner requete={settingsQuery} />
        ) : (
          <div className="grid gap-6 lg:grid-cols-2" role="status" aria-label="Chargement…">
            <SkeletonCard lignes={4} annoncer={false} />
            <SkeletonCard lignes={4} annoncer={false} />
          </div>
        )}
      </PageContainer>
    );
  }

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
    // Le bouton « Rétablir » disparaît avec l'écart : le focus irait sur la page. Il revient
    // au champ rétabli.
    document.getElementById(FIELD_IDS[key])?.focus();
    if (key === "changeover_day") {
      setDrafts((prev) => (prev ? { ...prev, changeover_day: defaultDrafts.changeover_day } : prev));
      set("mandate_changeover", defaults.mandate_changeover);
      return;
    }
    setDraft(key, defaultDrafts[key]);
  }

  /** L'action « Rétablir <défaut> », ou rien quand le champ est déjà à son défaut. */
  function defaultAction(key: NumericKey, label: ReactNode): ReactNode {
    if (atDefault(key)) return null;
    return <DefaultHint onReset={() => resetToDefault(key)}>{label}</DefaultHint>;
  }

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
      },
    });
  }

  const changeoverReset = defaultAction(
    "changeover_day",
    formatMmddLabel(defaults.mandate_changeover),
  );

  return (
    <PageContainer largeur="xl">
      <form className="flex flex-col gap-6" onSubmit={handleSubmit} noValidate>
        <PageHeader titre="Paramètres" description={PAGE_SUBTITLE} />

        <ErrorBanner erreur={updateMutation.error} />

        {/* Les deux sauvegardes se règlent exactement de la même façon : deux cartes
            jumelles obligeaient à comparer de loin des champs identiques. Une seule carte,
            deux colonnes séparées d'un filet, et ce que chacune sauvegarde se dit en
            qualificatif du titre plutôt qu'en ligne d'introduction. */}
        <SectionCard titre="Sauvegardes">
          <div className="grid gap-6 md:grid-cols-2 md:divide-x md:[&>*:last-child]:pl-6 md:[&>*:first-child]:pr-6">
            <BackupSubsection
              titre="Base de données"
              note="comptes, droits, mandats, journal…"
            >
              <CronField
                idPrefix="db-cron"
                value={form.db_backup_cron}
                defaultValue={defaults.db_backup_cron}
                onChange={(v) => set("db_backup_cron", v)}
              />
              <FormField
                id="db-max"
                libelle="Copies conservées"
                {...helpProps(
                  errors.db_backup_max_count,
                  defaultAction("db_backup_max_count", defaults.db_backup_max_count),
                )}
              >
                <NumericInput
                  className="max-w-24"
                  value={drafts.db_backup_max_count}
                  onChange={(raw) => setDraft("db_backup_max_count", raw)}
                />
              </FormField>
            </BackupSubsection>

            <BackupSubsection
              titre="Médias"
              note="photos de profil, bulletins d'adhésion"
            >
              <CronField
                idPrefix="media-cron"
                value={form.media_backup_cron}
                defaultValue={defaults.media_backup_cron}
                onChange={(v) => set("media_backup_cron", v)}
              />
              <FormField
                id="media-max"
                libelle="Copies conservées"
                {...helpProps(
                  errors.media_backup_max_count,
                  defaultAction("media_backup_max_count", defaults.media_backup_max_count),
                )}
              >
                <NumericInput
                  className="max-w-24"
                  value={drafts.media_backup_max_count}
                  onChange={(raw) => setDraft("media_backup_max_count", raw)}
                />
              </FormField>
            </BackupSubsection>
          </div>
        </SectionCard>

        <div className="grid gap-6 lg:grid-cols-2">
          {/* Les trois plafonds se lisent ensemble : le global encadre les deux autres. */}
          <SectionCard titre="Taille maximale des envois">
            <div className="flex flex-col gap-5">
              <SizeField
                id="max-photo"
                label="Photo de profil"
                value={drafts.max_photo_size_bytes}
                error={errors.max_photo_size_bytes}
                action={defaultAction(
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
                action={defaultAction(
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
                action={defaultAction(
                  "max_request_body_bytes",
                  formaterOctets(defaults.max_request_body_bytes),
                )}
                onChange={(raw) => setDraft("max_request_body_bytes", raw)}
              />
            </div>
          </SectionCard>

          <SectionCard titre="Mandat">
            <div className="flex flex-col gap-5">
              {/* Deux contrôles pour une date : un groupe nommé par sa légende, chaque contrôle
                  nommé à part (Jour, Mois), l'erreur et le retour au défaut sous les deux. */}
              <FieldSet className="gap-2">
                <FieldLegend variant="label">Date de changement de mandat</FieldLegend>
                <div className="flex items-center gap-2">
                  <NumericInput
                    id={FIELD_IDS.changeover_day}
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
                </div>
                {errors.changeover_day ? (
                  <FieldError id="changeover-error">{errors.changeover_day}</FieldError>
                ) : null}
                {changeoverReset ? <FieldDescription>{changeoverReset}</FieldDescription> : null}
              </FieldSet>
              <FormField
                id="mandate-start-year"
                libelle="Première année de mandat"
                {...helpProps(
                  errors.mandate_start_year,
                  defaultAction("mandate_start_year", defaults.mandate_start_year),
                )}
              >
                <NumericInput
                  className="max-w-24"
                  value={drafts.mandate_start_year}
                  onChange={(raw) => setDraft("mandate_start_year", raw)}
                />
              </FormField>
              {/* Ce que la date produit, plutôt qu'une phrase qui explique la règle : elle suit
                  la saisie et se vérifie d'un coup d'œil. */}
              <p className="text-sm text-muted-foreground">
                Année de mandat en cours :{" "}
                <strong className="font-semibold text-foreground">
                  {getCurrentMandateYear(new Date(), form.mandate_changeover)}
                </strong>
              </p>
            </div>
          </SectionCard>
        </div>

        <SaveBar
          collante
          modifie={dirty}
          enCours={updateMutation.isPending}
          desactive={!dirty || hasErrors}
          enregistre={updateMutation.isSuccess && !dirty}
        />
      </form>

      <UnsavedChangesDialog
        blocage={blocker}
        description="Les paramètres modifiés ne sont pas enregistrés. Si vous quittez la page, ils seront perdus."
      />
    </PageContainer>
  );
}

/** Une moitié de la carte « Sauvegardes » : ce qui est sauvegardé, sa cadence, sa rétention. */
function BackupSubsection({
  titre,
  note,
  children,
}: {
  titre: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-5">
      <h3 className="text-sm font-semibold">
        {titre} <span className="font-normal text-muted-foreground">— {note}</span>
      </h3>
      {children}
    </section>
  );
}

interface SizeFieldProps {
  id: string;
  label: string;
  value: string; // draft, in MiB
  error?: string;
  /** « Rétablir 5 Mo », ou rien quand le champ est à son défaut. */
  action?: ReactNode;
  onChange: (raw: string) => void;
}

function SizeField({ id, label, value, error, action, onChange }: SizeFieldProps) {
  return (
    <FormField id={id} libelle={label} {...helpProps(error, action)}>
      <InputGroup className="max-w-36">
        <InputGroupInput
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText>Mo</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    </FormField>
  );
}
