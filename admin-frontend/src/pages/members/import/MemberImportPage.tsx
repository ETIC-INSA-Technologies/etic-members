import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { replaceEqualDeep, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  DataTableBulkActions,
  DataTableSelectFilter,
  DataTableToolbar,
  DataTableViewOptions,
  DraftResumeDialog,
  ErrorBanner,
  ExplainedBadge,
  PageContainer,
  PageHeader,
  QueryErrorBanner,
  SectionCard,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  compte,
  createDataTableColumnHelper,
  formaterDateHeureLongue,
  useColumnPrefs,
  useDataTable,
  useDebouncedValue,
} from "@etic-insa/ui";
import type {
  DataTableColumnDef,
  DataTableUnite,
  DraftResumeDialogProps,
  RowSelectionState,
} from "@etic-insa/ui";
import { ErreurApi } from "@etic-insa/auth";
import { membersApi } from "../../../api/members";
import { useMemberImportDraft, useMemberImportSchema } from "../../../hooks/useMemberImport";
import { positionsQueryOptions, usePositions } from "../../../hooks/usePositions";
import { usePoles } from "../../../hooks/usePoles";
import { useMandateYears } from "../../../hooks/useMandate";
import { useDraftUtility } from "../../../hooks/useDraftUtility";
import { useAuth } from "../../../auth/AuthContext";
import { SkeletonStatus } from "../../../components/Skeletons";
import {
  MAX_FILE_BYTES,
  mapColumns,
  parseCsv,
  readCsvFile,
  resolvePositionCell,
  rowValues,
  toCsv,
} from "./csv";
import { emailKey, findDuplicates, rowErrors, rowSignature } from "./validate";
import { MemberImportSummaryDialog } from "./MemberImportSummaryDialog";
import { MemberImportDoneDialog } from "./MemberImportDoneDialog";
import { ImportTable, PositionGroupOptions, positionName } from "./ImportTable";
import { ImportDropZone } from "./ImportDropZone";
import { ImportColumnsPanel } from "./ImportColumnsPanel";
import {
  CLEAR_POSITION_VALUE,
  FILTER_STATES,
  POSITION_COLUMN_KEY,
  POSITION_COLUMN_LABEL,
  STATE_BADGE_LABEL,
  groupByPole,
} from "./model";
import type { ImportColumn, RowState } from "./model";
import { PLAN_CHANGED } from "../../../types/api";
import type {
  MemberImportCommitRequest,
  MemberImportCommitResponse,
  MemberImportDraft,
  MemberImportDraftPayload,
  MemberImportMode,
  MemberImportPlanRequest,
  MemberImportPreviewResponse,
  MemberImportRowIn,
  MemberImportRowOut,
  MemberImportSchemaResponse,
  Position,
} from "../../../types/api";

let rowSeq = 0;
function nextRowKey(): string {
  rowSeq += 1;
  return `row-${Date.now().toString(36)}-${rowSeq}`;
}

/** The plan request as the page builds it: the generated type leaves `rows` optional. */
type PlanRequest = MemberImportPlanRequest & { rows: MemberImportRowIn[] };

/** A server verdict, together with what it was computed from — see `serverRow` in the page. */
interface Verdict {
  rows: Map<string, MemberImportRowOut>;
  /** `rowSignature` of each line as sent. */
  signatures: Map<string, string>;
  /** The e-mails duplicated in the file as sent. */
  duplicated: Set<string>;
}

/**
 * `previous` lends its row objects to the lines whose verdict did not change: the memoised rows
 * compare `server` by identity, so a fresh copy of an identical verdict would re-render all five
 * hundred of them each time an answer lands — for the one line that was actually edited.
 */
function toVerdict(
  sent: MemberImportRowIn[],
  plan: MemberImportPreviewResponse,
  previous: Verdict | null,
): Verdict {
  return {
    rows: new Map(
      plan.rows.map((row) => [row.key, replaceEqualDeep(previous?.rows.get(row.key), row)]),
    ),
    signatures: new Map(sent.map((row) => [row.key, rowSignature(row)])),
    duplicated: findDuplicates(sent).emails,
  };
}

const VALIDATE_KEY = "member-import-validate";

/**
 * Clé de cache de la validation d'un tableau : son contenu, condensé. La chaîne JSON entière
 * (cinq cents lignes) servait de clé — React Query la hache et la compare à chaque rendu, et la
 * garde en mémoire pour chaque version du tableau. Un condensé de 53 bits (cyrb53), plus la
 * longueur, rend une collision négligeable.
 */
function validationKey(json: string): readonly [string, number, number] {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [VALIDATE_KEY, json.length, 4294967296 * (2097151 & h2) + (h1 >>> 0)];
}

const LIGNES: DataTableUnite = { singulier: "ligne", pluriel: "lignes" };

/** The bulk menu's « remove the position » option, also shown in its trigger once chosen. */
const BULK_CLEAR_LABEL = "— (retirer le poste)";

/** Toujours en tête, hors préférences : la case de sélection, puis l'état. */
const LEADING = ["select", "state"] as const;

/** Colonnes affichées tant que la personne n'a rien choisi : l'identité, puis le poste. */
const DEFAULT_VISIBLE = ["email", "first_name", "last_name", POSITION_COLUMN_KEY, "phone"];

/** An ignored line receives no position (its own menu is disabled): it is not selectable. */
const notSkipped = (row: MemberImportRowIn) => row.mode !== "skip";

const aide = createDataTableColumnHelper<MemberImportRowIn>();

export function MemberImportPage() {
  const { hasPermission } = useAuth();
  if (!hasPermission("eticmembers.members.manage")) {
    return (
      <PageContainer>
        <Alert variant="info">
          <AlertDescription>
            Vous n'avez pas la permission nécessaire (eticmembers.members.manage) pour importer
            des membres.
          </AlertDescription>
        </Alert>
      </PageContainer>
    );
  }
  return <MemberImportLoader />;
}

const TITRE = "Importer des membres";
const DESCRIPTION_SANS_FICHIER = "Ajouter plusieurs membres à partir d'un fichier CSV.";

/**
 * The field spec drives the column mapping, the inputs and the validation: load it first.
 *
 * Tant qu'elle manque (chargement ou échec), la page garde son cadre et le vrai en-tête de sa
 * première étape (sans fichier, « Enregistrer » est désactivé ; « Quitter » ramène déjà à la
 * liste), le bandeau d'erreur dans ses gouttières. Pendant le chargement, la vraie zone de
 * dépôt, désactivée, ses textes fixes compris — ils font sa hauteur, qu'aucune barre ne suit
 * d'un écran à l'autre ; seuls les champs importables, qui viennent de la spécification, y sont
 * en barres.
 */
function MemberImportLoader() {
  const schemaQuery = useMemberImportSchema();
  const navigate = useNavigate();
  // Une fois reçue, la spécification sert jusqu'au bout : l'échec d'un rechargement ne doit pas
  // démonter un import en cours (fichier, correspondances, corrections).
  if (schemaQuery.data) return <MemberImportContent schema={schemaQuery.data} />;
  return (
    <PageContainer>
      <PageHeader
        titre={TITRE}
        description={DESCRIPTION_SANS_FICHIER}
        actions={
          <>
            <Button variant="outline" onClick={() => navigate("/members")}>
              Quitter
            </Button>
            <Button disabled>Enregistrer</Button>
          </>
        }
      />
      {schemaQuery.isError ? (
        <QueryErrorBanner requete={schemaQuery} />
      ) : (
        <>
          <SkeletonStatus />
          <Card>
            <CardContent>
              <ImportDropZone onFile={() => {}} onDownloadSample={() => {}} fields={null} />
            </CardContent>
          </Card>
        </>
      )}
    </PageContainer>
  );
}

function MemberImportContent({ schema }: { schema: MemberImportSchemaResponse }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { hasPermission, logout } = useAuth();
  const draftQuery = useMemberImportDraft();
  // Handing out a position is managing the organisation (`org.manage`, which the server checks
  // at plan and commit time); the column also reads the positions and poles (`org.read`).
  const canAssignPositions =
    hasPermission("eticmembers.org.read") && hasPermission("eticmembers.org.manage");
  const positionsQuery = usePositions(canAssignPositions);
  const polesQuery = usePoles(canAssignPositions);
  const mandateYear = useMandateYears(canAssignPositions).data?.current;
  const fields = schema.fields;
  const fieldByKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  // Every column the file may carry: the member fields, plus « Poste » — mapped like a field, but
  // feeding the row's position rather than a member value.
  const csvColumns = useMemo(
    () => [...fields, schema.position_column],
    [fields, schema.position_column],
  );
  // Key of the « Poste » column in the mapping, as the server names it.
  const positionKey = schema.position_column.key;
  const columnByKey = useMemo(() => new Map(csvColumns.map((c) => [c.key, c])), [csvColumns]);

  const [rows, setRows] = useState<MemberImportRowIn[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  // Recognised CSV headers -> ETIC field, and the headers the file carries but we ignore.
  const [mappedColumns, setMappedColumns] = useState<Record<string, string>>({});
  const [ignoredColumns, setIgnoredColumns] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  // The file carries a « Poste » column this admin may not apply (see `handleFile`).
  const [positionColumnIgnored, setPositionColumnIgnored] = useState(false);

  const filledByFile = useMemo(() => new Set(Object.values(mappedColumns)), [mappedColumns]);
  const missingFields = useMemo(
    () => fields.filter((f) => !filledByFile.has(f.key)),
    [fields, filledByFile],
  );

  // Brouillon serveur : tout est dans useDraftUtility, partagé avec l'utilitaire de passation.
  // Rien n'est écrit avant qu'un fichier ait été lu — un tableau vide n'est pas un brouillon.
  const hasRows = rows.length > 0;

  // Sélection de lignes : elle n'existe que pour attribuer un poste à plusieurs lignes d'un
  // coup, donc elle apparaît avec la colonne « poste d'affectation » et disparaît avec elle.
  const [selection, setSelection] = useState<RowSelectionState>({});
  const clearSelection = useCallback(
    () => setSelection((s) => (Object.keys(s).length > 0 ? {} : s)),
    [],
  );

  const applyDraft = useCallback(
    (stored: MemberImportDraft) => {
      setRows(
        (stored.payload.rows ?? []).map((row) => ({
          key: row.key || nextRowKey(),
          // A draft saved back when the admin picked « créer » / « mettre à jour » by hand
          // carries those modes: they are now derived, so anything but « ignorer » imports.
          mode: row.mode === "skip" ? "skip" : "import",
          values: row.values ?? {},
          // A draft saved before the « poste d'affectation » column existed has none: neutral.
          position_id: row.position_id ?? null,
          position_name: row.position_name ?? null,
        })),
      );
      setFileName(stored.file_name);
      setMappedColumns(stored.payload.mapped_columns ?? {});
      setIgnoredColumns(stored.payload.ignored_columns ?? []);
      clearSelection();
    },
    [clearSelection],
  );

  const resetState = useCallback(() => {
    setRows([]);
    setFileName(null);
    setMappedColumns({});
    setIgnoredColumns([]);
    setPositionColumnIgnored(false);
    clearSelection();
  }, [clearSelection]);

  // Mémoïsé : l'autosauvegarde sérialise ce payload, et ne le refait que s'il change d'identité.
  const draftPayload = useMemo(
    () =>
      hasRows ? { rows, mapped_columns: mappedColumns, ignored_columns: ignoredColumns } : null,
    [hasRows, rows, mappedColumns, ignoredColumns],
  );
  const draft = useDraftUtility<MemberImportDraft, MemberImportDraftPayload>({
    draftQuery,
    payload: draftPayload,
    save: (payload, version) => membersApi.saveImportDraft(fileName, payload, version),
    remove: () => membersApi.deleteImportDraft(),
    applyDraft,
    resetState,
    exitTo: "/members",
    restartLabel: "Commencer un nouvel import",
  });
  const initialized = draft.initialized;

  // Toutes les colonnes de fiche se règlent dans le sélecteur, e-mail compris. Il identifie la
  // ligne, mais il n'est pas plus obligatoire que le nom, masquable de longue date : masquer une
  // colonne requise, c'est accepter de lire « Invalide » sans voir la cellule en cause.
  // Le poste d'affectation n'y figure que pour qui peut en attribuer : proposer de masquer une
  // colonne que la page n'affichera pas de toute façon ne dirait rien de vrai.
  //
  // Cet ordre est aussi l'ordre d'affichage par défaut, que le sélecteur réordonne ensuite : le
  // poste se range entre le nom et le téléphone, là où on l'attribue en relisant les identités.
  const optionalKeys = useMemo(() => {
    const keys: string[] = [];
    for (const field of fields) {
      if (canAssignPositions && field.key === "phone") keys.push(POSITION_COLUMN_KEY);
      keys.push(field.key);
    }
    if (canAssignPositions && !keys.includes(POSITION_COLUMN_KEY)) keys.push(POSITION_COLUMN_KEY);
    return keys;
  }, [fields, canAssignPositions]);
  // Clé suffixée : les dispositions enregistrées sous l'ancienne rangeaient l'e-mail hors du
  // sélecteur et le poste en bout de tableau. Les reprendre aurait collé l'e-mail tout à droite
  // (une colonne inconnue y est ajoutée) et laissé le nouvel ordre par défaut sans effet pour
  // quiconque a déjà ouvert la page.
  const { ordre, visibles, basculer, optionsTableau } = useColumnPrefs({
    cle: "member-import-columns-v2",
    colonnes: optionalKeys,
    visiblesParDefaut: DEFAULT_VISIBLE,
    fixesEnTete: LEADING,
  });

  async function handleFile(file: File) {
    setFileError(null);
    // `accept` only constrains the file picker — a drag-and-drop bypasses it. Without this, a
    // dropped .xlsx decodes to binary noise and fails later with a puzzling « aucune colonne
    // d'e-mail reconnue ».
    if (!/\.csv$/i.test(file.name)) {
      setFileError(
        `« ${file.name} » n'est pas un fichier CSV. Depuis un tableur, utilisez « Enregistrer sous » ` +
          "puis choisissez le format CSV.",
      );
      return;
    }
    // Checked before reading a byte: the row cap only speaks once the file is decoded and
    // parsed, which on a huge (or simply wrong) file means freezing the tab first.
    if (file.size > MAX_FILE_BYTES) {
      setFileError(
        `Fichier trop volumineux (${(file.size / 1024 / 1024).toFixed(1)} Mo, maximum ${MAX_FILE_BYTES / 1024 / 1024} Mo). ` +
          "Un import de membres pèse quelques dizaines de kilo-octets : vérifiez qu'il s'agit bien du bon fichier.",
      );
      return;
    }
    let table: string[][];
    try {
      table = parseCsv(await readCsvFile(file));
    } catch {
      setFileError("Fichier illisible : vérifiez qu'il s'agit bien d'un CSV.");
      return;
    }
    if (table.length < 2) {
      setFileError("Le fichier ne contient aucune ligne de données sous l'en-tête.");
      return;
    }

    const [headers, ...dataRows] = table;
    if (dataRows.length > schema.max_rows) {
      setFileError(
        `${dataRows.length} lignes : l'import est limité à ${schema.max_rows} membres à la fois. Découpez le fichier.`,
      );
      return;
    }

    // Without the right to hand positions out, the « Poste » column is not read at all: every
    // filled cell would otherwise block the whole import (server-side), and only setting each
    // line back to « — » by hand would lift it. It is listed with the ignored columns instead.
    const mapping = mapColumns(headers, canAssignPositions ? csvColumns : fields);
    if (!mapping.recognised.some((c) => c.field === "email")) {
      setFileError(
        "Aucune colonne d'adresse e-mail reconnue. L'e-mail identifie chaque membre : la colonne " +
          "« Email Address » du format Google est obligatoire.",
      );
      return;
    }

    // The « Poste » cells are matched against the positions, by exact name. Whatever does not
    // match — or everything, when the list cannot be read — travels as a name the server
    // resolves or refuses with a reason, shown under the menu.
    let positions: Position[] = [];
    if (canAssignPositions && mapping.recognised.some((c) => c.field === positionKey)) {
      try {
        // The cache the column's own `usePositions` already filled: no second round trip.
        const loaded = await queryClient.ensureQueryData(positionsQueryOptions);
        positions = loaded.items;
      } catch {
        // The server resolves the names on its own: nothing is lost, only the instant match.
      }
    }

    setRows(
      dataRows.map((cells) => {
        const { [positionKey]: positionCell, ...values } = rowValues(cells, mapping, csvColumns);
        return {
          key: nextRowKey(),
          mode: "import" as const,
          values,
          // No « Poste » column (or an empty cell): « — », the neutral choice.
          ...resolvePositionCell(positionCell, positions),
        };
      }),
    );
    setFileName(file.name);
    setMappedColumns(
      Object.fromEntries(mapping.recognised.map((column) => [column.header, column.field])),
    );
    setIgnoredColumns(mapping.ignored);
    setPositionColumnIgnored(
      !canAssignPositions && mapColumns(headers, [schema.position_column]).recognised.length > 0,
    );
    // Show every column the file fills, so nothing imported stays out of sight. De-duplicated:
    // several columns may feed one field (Mobile + Work Phone), and toggling a key twice hides it.
    // « Poste » included when the picker offers it (`optionalKeys`): a file that names the
    // positions brings their column back too.
    for (const key of new Set(mapping.recognised.map((column) => column.field))) {
      if (optionalKeys.includes(key) && !visibles.includes(key)) basculer(key);
    }
  }

  /**
   * Two models on purpose: the Google one is its bulk-upload template verbatim, so one file both
   * creates the Google accounts and imports here — but it has no column for a birth date, a status
   * the external ids or a position. The ETIC one covers every importable column, and is for us
   * only.
   */
  function downloadSample(kind: "google" | "etic") {
    const google = kind === "google";
    const csv = google
      ? toCsv([schema.sample_headers, ...schema.sample_rows])
      : toCsv([schema.etic_sample_headers, ...schema.etic_sample_rows]);
    // The BOM is what makes Excel open the accented names correctly.
    const blob = new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = google ? "modele-import-membres-google.csv" : "modele-import-membres-etic.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  // These are props of a memoised row, so their identity must be stable: a fresh closure each
  // render would re-render all 500 lines at every keystroke. Hence `useCallback` + the
  // functional `setRows`, which needs no dependency on the current rows.
  const setValue = useCallback((key: string, field: string, value: string) => {
    setRows((prev) =>
      prev.map((row) =>
        row.key === key ? { ...row, values: { ...row.values, [field]: value || null } } : row,
      ),
    );
    // Editing the e-mail changes *who* the row designates, so whether it creates or updates
    // may flip: the next validation (debounced below) re-derives it against the database.
  }, []);

  const setMode = useCallback((key: string, mode: MemberImportMode) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, mode } : row)));
  }, []);

  const setPosition = useCallback((key: string, positionId: string) => {
    setRows((prev) =>
      prev.map((row) =>
        // The menu has the last word: whatever the file's cell said is dropped with the choice.
        row.key === key ? { ...row, position_id: positionId || null, position_name: null } : row,
      ),
    );
  }, []);

  // Shown to whoever may hand positions out — and to anybody else as soon as a line carries one
  // (a draft resumed from another admin), so the server's refusal points at a visible cell that
  // can be set back to « — ». Memoised: a prop of every memoised row.
  const positionGroups = useMemo(() => {
    const poleNameByCode = new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name]));
    return groupByPole(positionsQuery.data?.items ?? [], poleNameByCode);
  }, [positionsQuery.data, polesQuery.data]);

  const carriesPosition = useMemo(
    () => rows.some((row) => row.position_id || row.position_name),
    [rows],
  );
  const positionColumn = useMemo(
    () => (canAssignPositions || carriesPosition ? positionGroups : null),
    [canAssignPositions, carriesPosition, positionGroups],
  );

  const removeRow = useCallback((key: string) => {
    setRows((prev) => prev.filter((row) => row.key !== key));
  }, []);

  // Two layers: instant client-side checks while typing (formats, lengths, duplicates inside the
  // file), and the authoritative server validation — the only one that knows the members already
  // in base — replayed on a debounce and again at commit time.
  // `rowErrors` est mis en cache par objet ligne : seule la ligne modifiée est revalidée.
  const clientErrors = useMemo(() => {
    const map = new Map<string, Readonly<Record<string, string>>>();
    for (const row of rows) map.set(row.key, rowErrors(row, fields));
    return map;
  }, [rows, fields]);

  // Les lignes en double et les adresses qu'elles partagent, en un seul passage.
  const { keys: duplicates, emails: currentDuplicated } = useMemo(
    () => findDuplicates(rows),
    [rows],
  );

  // `file_name` travels with the rows: the commit audits the file the members actually came
  // from, which the stored draft cannot be trusted to still be holding.
  const planRequest: PlanRequest = useMemo(() => ({ rows, file_name: fileName }), [rows, fileName]);
  // Mémoïsé : sans cela, taper un caractère dans le champ de recherche re-sérialisait les
  // cinq cents lignes du tableau, qui n'ont pourtant pas bougé.
  const rowsJson = useMemo(() => JSON.stringify(rows), [rows]);
  const debouncedRowsJson = useDebouncedValue(rowsJson, 700);
  const debouncedKey = useMemo(() => validationKey(debouncedRowsJson), [debouncedRowsJson]);

  /**
   * La validation serveur est une **lecture dérivée des lignes**, pas une mutation : sa clé de
   * cache, c'est le contenu du tableau. En `useQuery`, React Query jette pour nous les réponses
   * hors séquence (une réponse pour d'anciennes lignes ne peut plus s'afficher sur les
   * nouvelles : ce n'est pas sa clé), le cache est réutilisable quand l'admin annule puis refait
   * une correction, et l'état « verdict + lignes qu'il décrit » disparaît de la page.
   *
   * En `useMutation`, une réponse tardive écrasait la récente et la page ne s'en remettait
   * jamais : « Vérification… » à demeure, et un tableau qui annonçait « Création » sur des
   * lignes qui allaient en réalité mettre à jour un membre existant.
   *
   * Le verdict mis en cache embarque les signatures des lignes **qu'il décrit** (voir
   * `toVerdict`) : c'est ce qui permet de garder le précédent affiché pendant que le suivant est
   * en route (`placeholderData`) sans qu'il parle à tort des lignes modifiées entre-temps.
   */
  // The last verdict built, whichever request it answered: only lends identities (`toVerdict`),
  // so a late answer landing here does no harm. Written outside render, by the fetches.
  const lastVerdict = useRef<Verdict | null>(null);
  const buildVerdict = useCallback(
    (sent: MemberImportRowIn[], plan: MemberImportPreviewResponse) => {
      lastVerdict.current = toVerdict(sent, plan, lastVerdict.current);
      return lastVerdict.current;
    },
    [],
  );

  const validationQuery = useQuery({
    queryKey: debouncedKey,
    queryFn: async () => {
      const sent = JSON.parse(debouncedRowsJson) as MemberImportRowIn[];
      return buildVerdict(sent, await membersApi.validateImport({ rows: sent }));
    },
    // Sur la valeur débouncée, pas sur `rows` : sinon la toute première fenêtre de debounce
    // enverrait une validation du tableau vide, celui d'avant la lecture du fichier.
    enabled: initialized && debouncedRowsJson !== "[]",
    // Le contenu des lignes est la clé : une réponse ne peut pas se périmer sans changer de clé.
    staleTime: Infinity,
    // Un verdict de cinq cents lignes par version du tableau : on ne garde en cache que de quoi
    // revenir sur une correction annulée aussitôt, pas toute la séance.
    gcTime: 30_000,
    // Sans cela, chaque nouvelle clé (un clic sur « Ignorer », une frappe) repartait d'un verdict
    // vide : les cinq cents lignes repassaient à « Vérification… » le temps de l'aller-retour,
    // puis se re-rendaient toutes à la réponse — la page semblait se recharger à chaque clic.
    placeholderData: (previous) => previous,
  });

  // « Vérification… » : une réponse est en route, ou la dernière ne porte pas sur le tableau
  // affiché. C'est un état de la *page*, pas des lignes — voir juste en dessous.
  const isStale =
    hasRows &&
    (debouncedRowsJson !== rowsJson ||
      validationQuery.data === undefined ||
      validationQuery.isFetching);

  /**
   * Le verdict est périmé **ligne par ligne**, pas en bloc.
   *
   * Jeter tout le verdict parce qu'une cellule a changé faisait mentir le tableau pendant les
   * 700 ms du debounce : chaque ligne « Mise à jour » repassait à « Création », le membre existant
   * qu'elle complète disparaissait, et les 500 lignes se re-rendaient deux fois par salve de
   * frappe. Or ce que le serveur dit d'une ligne ne dépend que d'elle — sauf les doublons, qui
   * dépendent des e-mails et des modes du fichier. D'où les deux contrôles (voir `validate.ts`) :
   * corriger un téléphone ou ignorer une ligne ne périme que cette ligne-là (et, si elle était en
   * doublon, celles qui partagent son adresse).
   */
  const validated = validationQuery.data ?? null;

  // L'ordre d'affichage des colonnes mobiles, poste d'affectation compris : il suit les
  // préférences du sélecteur de colonnes.
  //
  // Masquer la colonne est un choix d'affichage, et il cède devant deux choses : un refus du
  // serveur, qui doit rester lisible dans la cellule qu'il désigne (sinon la ligne est
  // « Invalide » sans qu'on voie pourquoi), et un brouillon repris qui porte des postes alors
  // que l'administrateur ne peut pas en attribuer — la colonne n'est alors pas dans son
  // sélecteur, et c'est le seul endroit où il peut remettre « — ».
  const hasPositionError = useMemo(() => {
    if (validated === null) return false;
    for (const row of validated.rows.values()) if (row.position_error) return true;
    return false;
  }, [validated]);
  const forcePositionColumn = !canAssignPositions || hasPositionError;

  const columns = useMemo<ImportColumn[]>(() => {
    const ordered: ImportColumn[] = [];
    for (const key of ordre) {
      if (key === POSITION_COLUMN_KEY) {
        // Forcée, elle reprend sa place enregistrée plutôt que de filer en bout de tableau.
        if (positionColumn && (forcePositionColumn || visibles.includes(key)))
          ordered.push({ kind: "position", key: POSITION_COLUMN_KEY });
        continue;
      }
      if (!visibles.includes(key)) continue;
      const field = fieldByKey.get(key);
      if (field) ordered.push({ kind: "field", key, field });
    }
    // Hors du sélecteur (pas le droit d'attribuer) : elle n'a pas de place enregistrée.
    if (
      positionColumn &&
      forcePositionColumn &&
      !ordered.some((column) => column.kind === "position")
    ) {
      ordered.push({ kind: "position", key: POSITION_COLUMN_KEY });
    }
    return ordered;
  }, [ordre, visibles, fieldByKey, positionColumn, forcePositionColumn]);

  const serverRow = useCallback(
    (row: MemberImportRowIn): MemberImportRowOut | undefined => {
      if (validated === null) return undefined;
      if (validated.signatures.get(row.key) !== rowSignature(row)) return undefined;
      const email = emailKey(row);
      if (validated.duplicated.has(email) !== currentDuplicated.has(email)) return undefined;
      return validated.rows.get(row.key);
    },
    [validated, currentDuplicated],
  );

  /**
   * Le verdict du serveur ligne par ligne, résolu **une fois** par salve.
   *
   * `serverRow` resérialise la ligne pour savoir si le verdict tient encore (`rowSignature`) :
   * l'appeler depuis les états, depuis le décompte et depuis chaque ligne rendue, c'était trois
   * `JSON.stringify` par ligne à chaque frappe — trois mille sur un fichier de mille lignes.
   * Les valeurs restent celles de `validated.rows`, donc l'identité que `ImportRow` compare ne
   * change pas : les lignes non touchées ne se re-rendent toujours pas.
   */
  const serverByKey = useMemo(() => {
    const byKey = new Map<string, MemberImportRowOut | undefined>();
    for (const row of rows) byKey.set(row.key, serverRow(row));
    return byKey;
  }, [rows, serverRow]);

  function rowState(row: MemberImportRowIn): RowState {
    if (row.mode === "skip") return "skipped";
    if (Object.keys(clientErrors.get(row.key) ?? {}).length > 0) return "invalid";
    if (duplicates.has(row.key)) return "duplicate";

    const server = serverByKey.get(row.key);
    // No verdict for this line yet: it cannot be announced as a creation — only the server knows
    // whether the address is already in base, and answering « Création » before it has spoken is
    // the one thing this state exists to avoid.
    if (!server) return "pending";
    if (
      Object.keys(server.field_errors).length > 0 ||
      server.errors.length > 0 ||
      server.position_error
    )
      return "invalid";
    // The server matched the e-mail against the database: it, not the admin, decides.
    return server.existing ? "update" : "ready";
  }

  const states = useMemo(() => {
    const map = new Map<string, RowState>();
    for (const row of rows) map.set(row.key, rowState(row));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, clientErrors, duplicates, serverByKey]);

  const counts = useMemo(() => {
    const tally = {
      pending: 0,
      ready: 0,
      update: 0,
      duplicate: 0,
      invalid: 0,
      skipped: 0,
    };
    for (const state of states.values()) tally[state] += 1;
    return tally;
  }, [states]);

  /**
   * Lignes en erreur par colonne de fiche — pour le sélecteur de colonnes, et lui seul.
   *
   * Une erreur ne s'affiche que dans la cellule qu'elle désigne : masquer sa colonne la rend
   * muette, et la ligne est rouge sans dire pourquoi. Le sélecteur compte donc ce qu'il cache.
   * Les lignes ignorées n'y comptent pas : elles ne sont pas importées, leurs valeurs ne
   * bloquent rien (c'est déjà la règle de `clientErrors` et de `rowState`).
   *
   * Le refus d'un poste (`position_error`) n'y figure pas, et c'est voulu : sa colonne se
   * réaffiche d'office dès qu'une ligne en porte un (`forcePositionColumn`), donc elle n'est
   * jamais le cas que ce décompte existe pour rattraper.
   */
  const errorCountByColumn = useMemo(() => {
    const byColumn = new Map<string, number>();
    const count = (key: string) => byColumn.set(key, (byColumn.get(key) ?? 0) + 1);
    for (const row of rows) {
      if (row.mode === "skip") continue;
      const client = clientErrors.get(row.key) ?? {};
      for (const key of Object.keys(client)) count(key);
      // Le serveur peut refuser un champ que le contrôle local accepte (un numéro que seule la
      // normalisation E.164 sait rejeter) : compté aussi, mais une seule fois par ligne.
      for (const key of Object.keys(serverByKey.get(row.key)?.field_errors ?? {})) {
        if (!(key in client)) count(key);
      }
    }
    return byColumn;
  }, [rows, clientErrors, serverByKey]);

  /**
   * Les colonnes **masquées** qui portent des erreurs, et le nombre de lignes concernées.
   *
   * Une colonne affichée n'y figure pas : ses cellules portent déjà le message, le répéter ici
   * ferait croire à un second problème. Le sélecteur de colonnes le dit sur chaque entrée, et
   * un badge à côté de son bouton le résume.
   */
  const flaggedColumns = useMemo(() => {
    const flagged = new Map<string, number>();
    for (const key of ordre) {
      const count = visibles.includes(key) ? 0 : (errorCountByColumn.get(key) ?? 0);
      if (count > 0 && fieldByKey.has(key)) flagged.set(key, count);
    }
    return flagged;
  }, [ordre, visibles, errorCountByColumn, fieldByKey]);
  // Clé stable du décompte : les colonnes du sélecteur ne se recalculent que s'il change.
  const flaggedKey = [...flaggedColumns].map(([key, n]) => `${key}:${n}`).join(",");

  const blocking = counts.duplicate + counts.invalid;
  // A line still being checked counts as importable: it is not *known* to be a problem, and the
  // « Enregistrer » button revalidates the whole table against the database anyway — the server,
  // not this tally, is what decides whether the import may run.
  const importable = counts.ready + counts.update + counts.pending;
  const readyToSave = rows.length > 0 && blocking === 0 && importable > 0;

  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState<"" | RowState>("");

  const visibleRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (stateFilter && states.get(row.key) !== stateFilter) return false;
      if (!needle) return true;
      const haystack = [row.values.email, row.values.first_name, row.values.last_name]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [rows, search, stateFilter, states]);

  // The selection only exists to hand a position to many lines: it comes and goes with the
  // « poste d'affectation » column *as displayed* — hidden in the picker, no checkboxes, or the
  // admin would assign positions they cannot see.
  const selectable = columns.some((column) => column.kind === "position");

  /*
   * Le tableau est rendu à la main (voir `ImportRow`), mais le sélecteur de colonnes et la barre
   * d'actions groupées de la bibliothèque lisent une instance de `useDataTable` : elle porte ici
   * les colonnes (nom, visibilité, ordre) et la sélection, sans rien afficher elle-même.
   *
   * Elle ne lit des lignes que leur clé et leur mode (sélectionnable ou non) : ses données ne
   * changent qu'avec eux. Lui passer les lignes à jour, c'était reconstruire ses cinq cents
   * lignes TanStack (et élaguer la sélection) à chaque frappe dans une cellule.
   */
  const tableShape = useMemo(
    () => visibleRows.map((row) => `${row.key}:${row.mode}`).join("\n"),
    [visibleRows],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tableRows = useMemo(() => visibleRows, [tableShape]);
  const tableColumns = useMemo<DataTableColumnDef<MemberImportRowIn>[]>(
    () => [
      aide.display({ id: "select", header: "Sélection", enableHiding: false }),
      aide.display({ id: "state", header: "État", enableHiding: false }),
      ...optionalKeys.map((key) => {
        const label =
          key === POSITION_COLUMN_KEY ? POSITION_COLUMN_LABEL : (fieldByKey.get(key)?.label ?? key);
        const errors = flaggedColumns.get(key) ?? 0;
        return aide.display({
          id: key,
          header: label,
          // Masquée avec des erreurs : la seule place où elles se lisent, c'est ici.
          meta: {
            libelle:
              errors > 0 ? `${label} — ${compte(errors, "ligne")} en erreur` : label,
          },
        });
      }),
      aide.display({ id: "actions", header: "Actions", enableHiding: false }),
    ],
    // `flaggedKey` résume `flaggedColumns`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [optionalKeys, fieldByKey, flaggedKey],
  );
  const table = useDataTable({
    donnees: tableRows,
    colonnes: tableColumns,
    idLigne: (row) => row.key,
    ...optionsTableau,
    selection,
    onSelectionChange: setSelection,
    ligneSelectionnable: notSkipped,
  });
  // Lu par `onSelectRow`, qui reste stable (prop des lignes mémoïsées).
  const tableRef = useRef(table);
  tableRef.current = table;
  const onSelectRow = useCallback(
    (row: MemberImportRowIn, checked: boolean, extendRange: boolean) => {
      // Le gestionnaire de TanStack tient l'ancre de la plage (Maj+clic), sur les lignes
      // affichées.
      tableRef.current
        .getRow(row.key, true)
        ?.getToggleSelectedHandler()({ target: { checked }, shiftKey: extendRange });
    },
    [],
  );

  // The selection never outlives what it designates: a newly ignored line leaves it (a deleted
  // or filtered-out one is dropped by `useDataTable`), and it empties when the column goes away
  // (the bar would otherwise act on lines that can no longer be unchecked).
  useEffect(() => {
    setSelection((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      if (!selectable) return {};
      const skipped = new Set(rows.filter((row) => row.mode === "skip").map((row) => row.key));
      if (!keys.some((key) => skipped.has(key))) return prev;
      return Object.fromEntries(keys.filter((key) => !skipped.has(key)).map((key) => [key, true]));
    });
  }, [selectable, rows]);

  const selectedCount = Object.values(selection).filter(Boolean).length;
  // "" = rien de choisi (bouton inactif) ; `CLEAR_POSITION_VALUE` = « retirer le poste ».
  const [bulkPosition, setBulkPosition] = useState("");
  // Une sélection vidée — par la barre, Échap, une attribution, un filtre — désarme aussi le
  // choix : la sélection suivante repart de « Choisir un poste… », jamais d'un « retirer » armé.
  useEffect(() => {
    if (selectedCount === 0) setBulkPosition("");
  }, [selectedCount]);

  /** Attribue (ou retire, avec « — ») le poste choisi à toutes les lignes sélectionnées. */
  function applyBulkPosition() {
    const keys = new Set(Object.keys(selection).filter((key) => selection[key]));
    if (keys.size === 0 || bulkPosition === "") return;
    const positionId = bulkPosition === CLEAR_POSITION_VALUE ? null : bulkPosition;
    setRows((prev) =>
      prev.map((row) =>
        keys.has(row.key) && row.mode !== "skip"
          ? // Comme la cellule : le choix l'emporte sur ce que disait le fichier.
            { ...row, position_id: positionId, position_name: null }
          : row,
      ),
    );
    clearSelection();
  }

  const [summaryPlan, setSummaryPlan] = useState<MemberImportPreviewResponse | null>(null);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [committed, setCommitted] = useState<MemberImportCommitResponse | null>(null);

  // The « Enregistrer » button revalidates against the live database, then shows the recap:
  // what is confirmed is exactly the plan the commit will re-run.
  const previewMutation = useMutation({
    mutationFn: (request: PlanRequest) => membersApi.validateImport(request),
    onSuccess: (data, variables) => {
      // Le récapitulatif et le tableau parlent alors des mêmes lignes : on alimente le cache de
      // la validation avec cette réponse fraîche, plutôt que de la laisser refaire un tour.
      queryClient.setQueryData(
        validationKey(JSON.stringify(variables.rows)),
        buildVerdict(variables.rows, data),
      );
      setSummaryPlan(data);
    },
  });

  const commitMutation = useMutation({
    mutationFn: async (request: MemberImportCommitRequest) => {
      // Save the draft first: the commit flags the *stored* draft as completed, so a stale
      // one would be the version offered on a later "reprendre".
      await draft.flushBeforeCommit();
      return membersApi.commitImport(request);
    },
    onSuccess: (data) => {
      // The file disabled the admin's own account, which revoked their session: the next
      // request would get a 401 and open « Session expirée » over the report. Logged out at
      // once instead, the login page saying why (navigating first: an authenticated visit
      // to /login with an `error` stays there).
      if (data.self_disabled) {
        draft.markCommitted(); // first: the draft guard would hold the navigation to save it
        // Dropped rather than invalidated (a refetch would 401): the next login, maybe another
        // admin's in this tab, must not be served the pre-import list or the purged draft.
        queryClient.removeQueries({ queryKey: ["members"] });
        queryClient.removeQueries({ queryKey: ["member-import-draft"] });
        navigate("/login?error=self_disabled", { replace: true });
        void logout();
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["members"] });
      queryClient.invalidateQueries({ queryKey: ["member-import-draft"] });
      draft.markCommitted(); // committed: nothing left to autosave
      setCommitted(data);
      setSummaryPlan(null);
    },
    onError: (error) => {
      // La base a bougé entre la vérification et le commit (un membre créé ailleurs) : rien n'a
      // été écrit, mais le tableau est périmé. On le revalide et on renvoie l'admin dessus
      // plutôt que de le laisser confirmer un récapitulatif qui ne décrit plus la réalité.
      if (error instanceof ErreurApi && error.code === PLAN_CHANGED) {
        setSummaryPlan(null);
        queryClient.invalidateQueries({ queryKey: [VALIDATE_KEY] });
        setValidationMessage(
          "La base a changé depuis la vérification : les lignes concernées ont été revérifiées. " +
            "Contrôlez le tableau, puis relancez l'enregistrement.",
        );
      }
    },
  });

  function openSummary() {
    if (!readyToSave) {
      setValidationMessage(
        blocking > 1
          ? `${compte(blocking, "ligne")} bloquent l'import (invalides ou en double) : corrigez-les, ignorez-les ou supprimez-les.`
          : blocking === 1
            ? "1 ligne bloque l'import (invalide ou en double) : corrigez-la, ignorez-la ou supprimez-la."
            : "Aucune ligne à importer.",
      );
      return;
    }
    setValidationMessage(null);
    previewMutation.mutate(planRequest);
  }

  // Ce que montrent les filtres change : la sélection, qui désignait ce qu'ils montraient, ne
  // vaut plus (comme sur la liste des membres).
  function changeSearch(value: string) {
    setSearch(value);
    clearSelection();
  }
  function changeStateFilter(value: "" | RowState) {
    setStateFilter(value);
    clearSelection();
  }

  const flaggedLabels = [...flaggedColumns.keys()].map((key) => fieldByKey.get(key)?.label ?? key);

  return (
    <PageContainer>
      <PageHeader
        titre={TITRE}
        description={
          fileName
            ? `Fichier « ${fileName} » — rien n'est enregistré avant votre confirmation.`
            : DESCRIPTION_SANS_FICHIER
        }
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => (hasRows ? setConfirmQuit(true) : navigate("/members"))}
            >
              Quitter
            </Button>
            {hasRows ? (
              <Button variant="destructive" onClick={() => setConfirmCancel(true)}>
                Annuler
              </Button>
            ) : null}
            <Button
              onClick={openSummary}
              disabled={!hasRows || previewMutation.isPending || !initialized}
            >
              {previewMutation.isPending ? "Validation…" : "Enregistrer"}
            </Button>
          </>
        }
      />

      {fileError ? (
        <Alert variant="destructive">
          <AlertDescription>{fileError}</AlertDescription>
        </Alert>
      ) : null}
      {positionColumnIgnored ? (
        <Alert variant="info">
          <AlertDescription>
            La colonne « Poste » du fichier est ignorée : attribuer un poste nécessite les
            permissions eticmembers.org.read et eticmembers.org.manage. Les membres seront importés
            sans poste.
          </AlertDescription>
        </Alert>
      ) : null}
      <ErrorBanner erreur={previewMutation.error} />
      <QueryErrorBanner requete={positionsQuery} />
      {/* Échec d'autosauvegarde et conflit d'écriture : rendus par l'utilitaire de brouillon. */}
      {draft.banners}

      {!hasRows ? (
        <Card>
          <CardContent>
            <ImportDropZone onFile={handleFile} onDownloadSample={downloadSample} fields={csvColumns} />
          </CardContent>
        </Card>
      ) : (
        <SectionCard
          titre={
            <span className="flex flex-wrap items-center gap-2">
              {compte(rows.length, "ligne")}
              {counts.ready > 0 ? (
                <Badge variant="success">{compte(counts.ready, "création")}</Badge>
              ) : null}
              {counts.update > 0 ? (
                <Badge>{compte(counts.update, "mise à jour", "mises à jour")}</Badge>
              ) : null}
              {blocking > 0 ? <Badge variant="destructive">{blocking} à corriger</Badge> : null}
              {counts.skipped > 0 ? (
                <Badge variant="secondary">{compte(counts.skipped, "ignorée")}</Badge>
              ) : null}
            </span>
          }
          actions={
            isStale ? <span className="text-sm text-muted-foreground">Vérification…</span> : null
          }
        >
          <div className="flex flex-col gap-4">
            <ImportColumnsPanel
              mappedColumns={mappedColumns}
              ignoredColumns={ignoredColumns}
              missingFields={missingFields}
              fieldByKey={columnByKey}
            />

            {validationMessage ? (
              <Alert variant="destructive">
                <AlertDescription>{validationMessage}</AlertDescription>
              </Alert>
            ) : null}

            <DataTableToolbar
              recherche={{
                valeur: search,
                onValeurChange: changeSearch,
                placeholder: "Rechercher par nom ou e-mail…",
                libelle: "Rechercher par nom ou e-mail",
              }}
              filtres={
                <DataTableSelectFilter
                  libelle="Filtrer par état"
                  libelleTous={`Tous les états (${rows.length})`}
                  valeur={stateFilter || null}
                  onValeurChange={(valeur) => changeStateFilter((valeur ?? "") as "" | RowState)}
                  options={FILTER_STATES.map((state) => ({
                    valeur: state,
                    libelle: `${STATE_BADGE_LABEL[state]} (${counts[state]})`,
                  }))}
                />
              }
              filtresActifs={[search.trim(), stateFilter].filter(Boolean).length}
              onReinitialiser={() => {
                setSearch("");
                setStateFilter("");
                clearSelection();
              }}
            >
              {/* Le compte seul se lirait comme un nombre de colonnes choisies : l'étiquette dit
                  en toutes lettres de quoi il s'agit, l'infobulle nomme lesquelles. */}
              {flaggedColumns.size > 0 ? (
                <ExplainedBadge
                  explication={`Erreurs dans des colonnes masquées : ${flaggedLabels.join(", ")}. Affichez-les pour corriger les cellules.`}
                  texteLu={` : ${flaggedLabels.join(", ")}. Affichez-les pour corriger les cellules.`}
                >
                  <Badge variant="destructive">
                    {compte(flaggedColumns.size, "colonne")} en erreur
                  </Badge>
                </ExplainedBadge>
              ) : null}
              <DataTableViewOptions table={table} />
            </DataTableToolbar>

            <ImportTable
              rows={visibleRows}
              states={states}
              serverByKey={serverByKey}
              fields={fields}
              columns={columns}
              positionGroups={positionColumn}
              mandateYear={mandateYear}
              selection={selectable ? selection : null}
              // Ce que les filtres montrent et qui est importé : la sélection de la table.
              allSelected={table.getIsAllRowsSelected()}
              someSelected={table.getIsSomeRowsSelected()}
              noneSelectable={!visibleRows.some(notSkipped)}
              onSelectAll={(checked) => table.toggleAllRowsSelected(checked)}
              onSelectRow={onSelectRow}
              onValue={setValue}
              onMode={setMode}
              onPosition={setPosition}
              onRemove={removeRow}
              racine={table.options.meta?.racine}
            />
          </div>
        </SectionCard>
      )}

      {/* Attribuer un poste ligne à ligne est tenable à trois, pas à cinquante : on coche
          (Maj+clic pour une plage, la case d'en-tête pour ce que les filtres montrent) et on
          attribue d'un geste. « — » retire le poste de la sélection. */}
      {hasRows && selectable ? (
        <DataTableBulkActions table={table} unite={LIGNES} feminin>
          <div className="flex items-center gap-2 text-sm">
            <span aria-hidden="true">Poste d'affectation</span>
            {/* Tant que rien n'est choisi, le bouton reste inactif : « retirer le poste » est
                une action à part entière, pas ce que fait un clic distrait. */}
            <Select<string>
              value={bulkPosition === "" ? null : bulkPosition}
              onValueChange={(next) => setBulkPosition(next ?? "")}
            >
              <SelectTrigger
                size="sm"
                // Fixed width: a long position would otherwise widen the bar past a phone screen.
                className="w-44 sm:w-64"
                aria-label="Poste à attribuer à la sélection"
              >
                <SelectValue>
                  {(value: string | null) =>
                    value === null
                      ? "Choisir un poste…"
                      : value === CLEAR_POSITION_VALUE
                        ? BULK_CLEAR_LABEL
                        : positionName(positionColumn ?? [], value)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={CLEAR_POSITION_VALUE}>{BULK_CLEAR_LABEL}</SelectItem>
                <PositionGroupOptions groups={positionColumn ?? []} />
              </SelectContent>
            </Select>
          </div>
          <Button size="sm" disabled={bulkPosition === ""} onClick={applyBulkPosition}>
            {bulkPosition === CLEAR_POSITION_VALUE
              ? "Retirer le poste"
              : "Attribuer à la sélection"}
          </Button>
        </DataTableBulkActions>
      ) : null}

      {draft.resumePrompt ? (
        <ImportResumeDialog
          draft={draft.resumePrompt}
          // L'échec d'une purge automatique (reçu périmé) : celui d'un clic, le dialogue l'affiche.
          erreur={draft.restart.error}
          onReprendre={() => draft.resume(draft.resumePrompt as MemberImportDraft)}
          onRepartir={() => draft.restart.mutateAsync()}
          onQuitter={() => navigate("/members")}
        />
      ) : null}

      {summaryPlan ? (
        <MemberImportSummaryDialog
          plan={summaryPlan}
          fields={fields}
          // Le commit rejoue le plan CONFIRMÉ, pas les lignes brutes : chaque ligne repart
          // avec l'action que la validation avait annoncée (`expected_action`). Si la base a
          // bougé entre-temps, le serveur refuse (409 `plan_changed`) au lieu d'exécuter en
          // silence un plan que personne n'a validé.
          onConfirm={() =>
            commitMutation.mutateAsync({
              rows: summaryPlan.rows.map((row) => ({
                key: row.key,
                mode: row.mode,
                values: row.values,
                // The id the server resolved — from the menu or from the file's « Poste » cell:
                // what was confirmed is a position, not a name to look up again.
                position_id: row.position_id,
                position_name: null,
                expected_action: row.action,
                expected_mandate_action: row.mandate_action,
              })),
              file_name: fileName,
            })
          }
          onCancel={() => {
            setSummaryPlan(null);
            commitMutation.reset();
          }}
        />
      ) : null}

      {committed ? (
        <MemberImportDoneDialog result={committed} onClose={() => navigate("/members")} />
      ) : null}

      <ConfirmDialog
        ouvert={confirmQuit}
        onOuvertChange={(ouvert) => {
          setConfirmQuit(ouvert);
          if (!ouvert) draft.quit.reset();
        }}
        titre="Quitter l'import"
        destructif={false}
        libelleConfirmer="Quitter"
        description="Le brouillon reste enregistré : vous pourrez reprendre l'import au même point en rouvrant l'utilitaire. Aucun membre n'a été créé."
        onConfirmer={() => draft.quit.mutateAsync()}
      />

      <ConfirmDialog
        ouvert={confirmCancel}
        onOuvertChange={setConfirmCancel}
        titre="Annuler l'import"
        libelleConfirmer="Annuler l'import"
        description="Le brouillon sera définitivement supprimé et aucun membre ne sera créé. Les membres déjà enregistrés ne sont pas affectés."
        onConfirmer={async () => {
          await draft.restart.mutateAsync();
          navigate("/members");
        }}
      />
    </PageContainer>
  );
}

/** Le dialogue de reprise, dit pour un import : le fichier, le nombre de lignes, l'auteur. */
function ImportResumeDialog({
  draft,
  ...props
}: { draft: MemberImportDraft } & Pick<
  DraftResumeDialogProps,
  "erreur" | "onReprendre" | "onRepartir" | "onQuitter"
>) {
  // A committed import has nothing left to resume: its rows were dropped with the personal data
  // they carried, once the members they describe existed in their own table.
  const completed = draft.completed_at !== null;
  const rowCount = draft.payload.rows?.length ?? 0;
  // The draft is a single shared row: two admins preparing an import at the same time overwrite
  // one another. Naming the last author is what lets the second one notice.
  const by = draft.updated_by_label ? ` par ${draft.updated_by_label}` : "";
  const when = formaterDateHeureLongue(draft.updated_at);
  const fromFile = draft.file_name ? ` du fichier « ${draft.file_name} »` : "";

  return (
    <DraftResumeDialog
      {...props}
      titre={completed ? "Import déjà enregistré" : "Import en cours"}
      description={
        completed
          ? `L'import${fromFile} a été mené à son terme et enregistré le ${when}${by}.`
          : `Un import${fromFile} est en cours (${compte(rowCount, "ligne")}), modifié pour la dernière fois le ${when}${by}.`
      }
      reprenable={!completed}
      libelleRepartir={completed ? "Commencer un nouvel import" : "Repartir de zéro"}
    >
      {completed ? (
        <>
          <p>
            Les membres qu'il décrivait existent désormais dans leur propre fiche : le contenu du
            tableau, lui, n'a pas été conservé.
          </p>
          <p>Vous pouvez commencer un nouvel import à partir d'un autre fichier.</p>
        </>
      ) : (
        <p>
          Vous pouvez reprendre le tableau au même point, ou repartir de zéro (le brouillon sera
          supprimé — les membres déjà enregistrés ne sont pas affectés).
        </p>
      )}
    </DraftResumeDialog>
  );
}
