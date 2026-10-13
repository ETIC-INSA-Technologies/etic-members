import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { replaceEqualDeep, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../../api/client";
import { membersApi } from "../../../api/members";
import { useMemberImportDraft, useMemberImportSchema } from "../../../hooks/useMemberImport";
import { positionsQueryOptions, usePositions } from "../../../hooks/usePositions";
import { usePoles } from "../../../hooks/usePoles";
import { useMandateYears } from "../../../hooks/useMandate";
import { useColumnPrefs } from "../../../hooks/useColumnPrefs";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import { useDraftUtility } from "../../../hooks/useDraftUtility";
import { useAuth } from "../../../auth/AuthContext";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { DeleteButton } from "../../../components/DeleteButton";
import { ColumnPicker } from "../../../components/ColumnPicker";
import { BulkActionBar } from "../../../components/BulkActionBar";
import { RowCheckbox } from "../../../components/RowCheckbox";
import { SelectAllCheckbox } from "../../../components/SelectAllCheckbox";
import { useRowSelection } from "../../../hooks/useRowSelection";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { ArrowRightIcon, DownloadIcon, FileIcon, UploadIcon } from "../../../components/Icons";
import { Modal } from "../../../components/Modal";
import { PageHeader } from "../../../components/PageHeader";
import { QueryBoundary } from "../../../components/QueryBoundary";
import { RequiredMark } from "../../../components/RequiredMark";
import { NO_AUTOFILL } from "../../../utils/noAutofill";
import {
  MAX_FILE_BYTES,
  mapColumns,
  parseCsv,
  readCsvFile,
  resolvePositionCell,
  rowValues,
  toCsv,
} from "./csv";
import { duplicateKeys, duplicatedEmails, emailKey, rowSignature, validateRow } from "./validate";
import { MemberImportSummaryDialog } from "./MemberImportSummaryDialog";
import { MemberImportDoneDialog } from "./MemberImportDoneDialog";
import { displayValue, displayValueOrEmpty } from "./fieldValue";
import { PLAN_CHANGED } from "../../../types/api";
import type {
  MemberImportCommitRequest,
  MemberImportCommitResponse,
  MemberImportDraft,
  MemberImportDraftPayload,
  MemberImportFieldSpec,
  MemberImportMode,
  MemberImportPlanRequest,
  MemberImportPreviewResponse,
  MemberImportRowIn,
  MemberImportRowOut,
  MemberImportSchemaResponse,
  Position,
} from "../../../types/api";

/**
 * Visual state of a line, also used by the « état » filter and by the counters.
 *
 * `ready` vs `update` is not the admin's choice: the e-mail is the member's unique identifier, so
 * a line whose address is already in base updates, any other creates. Only the server knows which,
 * hence `pending` — defaulting to `ready` (green, « Création ») would announce a creation for a
 * line about to update an existing member.
 */
type RowState = "pending" | "ready" | "update" | "duplicate" | "invalid" | "skipped";

/** Spelled out in the badge's tooltip, the one place with room for an unambiguous wording. */
const STATE_LABEL: Record<RowState, string> = {
  pending: "En cours de vérification",
  ready: "Nouveau membre à créer",
  update: "Mise à jour d'un membre existant",
  duplicate: "Doublon dans le fichier",
  invalid: "Ligne invalide",
  skipped: "Ligne ignorée",
};

/** One word per state for the in-table badge; the full wording stays in the badge's title. */
const STATE_BADGE_LABEL: Record<RowState, string> = {
  pending: "Vérification…",
  ready: "Création",
  update: "Mise à jour",
  duplicate: "Doublon",
  invalid: "Invalide",
  skipped: "Ignorée",
};

/**
 * States offered by the « état » filter, in badge order. `pending` is left out: it is a transient
 * state of the *page* (a validation in flight), not a property of the line, so filtering on it
 * would empty itself as soon as the server answers. The filter reuses the badge wording so the
 * option and the column read the same.
 */
const FILTER_STATES: RowState[] = ["ready", "update", "duplicate", "invalid", "skipped"];

/** Clé et libellé de la colonne « poste d'affectation » dans le sélecteur de colonnes. Elle
 * s'y range comme une colonne de fiche, mais ne porte pas une valeur du fichier : d'où la
 * clé dédiée, distincte de celles de `FIELD_SPECS`. */
const POSITION_COLUMN_KEY = "position";
const POSITION_COLUMN_LABEL = "Poste d'affectation";

/** Valeur sentinelle du sélecteur de la barre groupée : « retirer le poste des lignes ». */
const CLEAR_POSITION_VALUE = "__clear__";

/** Une colonne déplaçable du tableau : une colonne de fiche, ou le poste d'affectation. */
type ImportColumn =
  | { kind: "field"; key: string; field: MemberImportFieldSpec }
  | { kind: "position"; key: typeof POSITION_COLUMN_KEY };

/** The assignable positions grouped by pole: the dropdown reads « pôle → poste ». */
interface PositionGroup {
  pole: string;
  poleName: string;
  positions: Position[];
}

function groupByPole(positions: Position[], poleNameByCode: Map<string, string>): PositionGroup[] {
  const groups = new Map<string, PositionGroup>();
  for (const position of positions) {
    const group = groups.get(position.pole) ?? {
      pole: position.pole,
      poleName: poleNameByCode.get(position.pole) ?? position.pole,
      positions: [],
    };
    group.positions.push(position);
    groups.set(position.pole, group);
  }
  // `GET /positions` ne trie que par nom : l'ordre « pôle puis poste » se fait ici, sinon les
  // groupes se rangeaient derrière le premier poste de chaque pôle par ordre alphabétique — et
  // se redistribuaient au moindre renommage.
  const collator = new Intl.Collator("fr", { sensitivity: "base" });
  for (const group of groups.values()) {
    group.positions.sort((a, b) => collator.compare(a.name, b.name));
  }
  return [...groups.values()].sort((a, b) => collator.compare(a.poleName, b.poleName));
}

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
    duplicated: duplicatedEmails(sent),
  };
}

export function MemberImportPage() {
  const { hasPermission } = useAuth();
  if (!hasPermission("eticmembers.members.manage")) {
    return (
      <div className="page">
        <div className="alert alert-info">
          Vous n'avez pas la permission nécessaire (eticmembers.members.manage) pour importer des
          membres.
        </div>
      </div>
    );
  }
  return <MemberImportLoader />;
}

/** The field spec drives the column mapping, the inputs and the validation: load it first. */
function MemberImportLoader() {
  const schemaQuery = useMemberImportSchema();
  return (
    <QueryBoundary query={schemaQuery}>
      {(schema) => <MemberImportContent schema={schema} />}
    </QueryBoundary>
  );
}

function MemberImportContent({ schema }: { schema: MemberImportSchemaResponse }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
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
  const {
    count: selectedCount,
    isSelected,
    toggle: toggleSelected,
    setPageSelection,
    clear: clearSelection,
    selectionState,
    selectedKeys,
    retain: retainSelection,
  } = useRowSelection<MemberImportRowIn>((row) => row.key);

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

  const draft = useDraftUtility<MemberImportDraft, MemberImportDraftPayload>({
    draftQuery,
    payload: hasRows
      ? { rows, mapped_columns: mappedColumns, ignored_columns: ignoredColumns }
      : null,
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
  const { prefs, toggle, reorder } = useColumnPrefs("member-import-columns-v2", optionalKeys, [
    "email",
    "first_name",
    "last_name",
    POSITION_COLUMN_KEY,
    "phone",
  ]);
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
      if (optionalKeys.includes(key) && !prefs.visible.includes(key)) toggle(key);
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

  // These three are props of a memoised row, so their identity must be stable: a fresh closure
  // each render would re-render all 500 lines at every keystroke. Hence `useCallback` + the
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
  const clientErrors = useMemo(() => {
    const map = new Map<string, Record<string, string>>();
    for (const row of rows) {
      map.set(row.key, row.mode === "skip" ? {} : validateRow(row.values, fields));
    }
    return map;
  }, [rows, fields]);

  const duplicates = useMemo(() => duplicateKeys(rows), [rows]);

  // `file_name` travels with the rows: the commit audits the file the members actually came
  // from, which the stored draft cannot be trusted to still be holding.
  const planRequest: PlanRequest = useMemo(() => ({ rows, file_name: fileName }), [rows, fileName]);
  // Mémoïsé : sans cela, taper un caractère dans le champ de recherche re-sérialisait les
  // cinq cents lignes du tableau, qui n'ont pourtant pas bougé.
  const rowsJson = useMemo(() => JSON.stringify(rows), [rows]);
  const debouncedRowsJson = useDebouncedValue(rowsJson, 700);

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
    queryKey: ["member-import-validate", debouncedRowsJson],
    queryFn: async () => {
      const sent = JSON.parse(debouncedRowsJson) as MemberImportRowIn[];
      return buildVerdict(sent, await membersApi.validateImport({ rows: sent }));
    },
    // Sur la valeur débouncée, pas sur `rows` : sinon la toute première fenêtre de debounce
    // enverrait une validation du tableau vide, celui d'avant la lecture du fichier.
    enabled: initialized && debouncedRowsJson !== "[]",
    // Le contenu des lignes est la clé : une réponse ne peut pas se périmer sans changer de clé.
    staleTime: Infinity,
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
  const currentDuplicated = useMemo(() => duplicatedEmails(rows), [rows]);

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
    for (const key of prefs.order) {
      if (key === POSITION_COLUMN_KEY) {
        // Forcée, elle reprend sa place enregistrée plutôt que de filer en bout de tableau.
        if (positionColumn && (forcePositionColumn || prefs.visible.includes(key)))
          ordered.push({ kind: "position", key: POSITION_COLUMN_KEY });
        continue;
      }
      if (!prefs.visible.includes(key)) continue;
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
  }, [prefs.order, prefs.visible, fieldByKey, positionColumn, forcePositionColumn]);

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
  // What a selection may hold: the displayed lines that are imported. An ignored line receives
  // no position (its own menu is disabled), so it is not selectable either.
  const selectableRows = useMemo(
    () => visibleRows.filter((row) => row.mode !== "skip"),
    [visibleRows],
  );
  const { allSelected, someSelected } = useMemo(
    () => selectionState(selectableRows),
    [selectionState, selectableRows],
  );
  // The selection never outlives what it designates: a deleted or newly ignored line leaves
  // it, and it empties when the column goes away (the bar would otherwise act on lines that can
  // no longer be unchecked).
  useEffect(() => {
    if (!selectable) clearSelection();
    else retainSelection(rows.filter((row) => row.mode !== "skip"));
  }, [selectable, rows, clearSelection, retainSelection]);
  // Les lignes sélectionnables affichées au moment du clic : la portée d'un Maj+clic. Tenue
  // dans une ref pour garder `onSelectRow` stable (prop des lignes mémoïsées), mise à jour
  // après rendu — jamais pendant, un rendu abandonné y laisserait des lignes jamais affichées.
  const selectableRowsRef = useRef(selectableRows);
  useLayoutEffect(() => {
    selectableRowsRef.current = selectableRows;
  }, [selectableRows]);
  const onSelectRow = useCallback(
    (row: MemberImportRowIn, extendRange: boolean) =>
      toggleSelected(row, extendRange ? selectableRowsRef.current : undefined),
    [toggleSelected],
  );
  // "" = rien de choisi (bouton inactif) ; `CLEAR_POSITION_VALUE` = « retirer le poste ».
  const [bulkPosition, setBulkPosition] = useState("");
  // Une sélection vidée — par la barre, Échap, une attribution, un filtre — désarme aussi le
  // choix : la sélection suivante repart de « Choisir un poste… », jamais d'un « retirer » armé.
  useEffect(() => {
    if (selectedCount === 0) setBulkPosition("");
  }, [selectedCount]);

  /** Attribue (ou retire, avec « — ») le poste choisi à toutes les lignes sélectionnées. */
  const applyBulkPosition = useCallback(() => {
    // The hook's own key set: a key no longer in the table is simply matched by no line.
    const keys = selectedKeys;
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
  }, [bulkPosition, clearSelection, selectedKeys]);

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
        ["member-import-validate", JSON.stringify(variables.rows)],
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
      if (error instanceof ApiError && error.code === PLAN_CHANGED) {
        setSummaryPlan(null);
        queryClient.invalidateQueries({ queryKey: ["member-import-validate"] });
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
        blocking > 0
          ? `${blocking} ligne(s) bloquent l'import (invalides ou en double) : corrigez-les, ignorez-les ou supprimez-les.`
          : "Aucune ligne à importer.",
      );
      return;
    }
    setValidationMessage(null);
    previewMutation.mutate(planRequest);
  }

  return (
    <div className="page">
      <PageHeader
        title="Importer des membres"
        subtitle={
          fileName
            ? `Fichier « ${fileName} » — rien n'est enregistré avant votre confirmation.`
            : "Ajouter plusieurs membres à partir d'un fichier CSV."
        }
        actions={
          <>
            <Button onClick={() => (hasRows ? setConfirmQuit(true) : navigate("/members"))}>
              Quitter
            </Button>
            {hasRows ? (
              <Button variant="danger" onClick={() => setConfirmCancel(true)}>
                Annuler
              </Button>
            ) : null}
            <Button
              variant="primary"
              onClick={openSummary}
              disabled={!hasRows || previewMutation.isPending || !initialized}
            >
              {previewMutation.isPending ? "Validation…" : "Enregistrer"}
            </Button>
          </>
        }
      />

      {fileError ? <div className="alert alert-error">{fileError}</div> : null}
      {positionColumnIgnored ? (
        <div className="alert alert-info">
          La colonne « Poste » du fichier est ignorée : attribuer un poste nécessite les permissions
          eticmembers.org.read et eticmembers.org.manage. Les membres seront importés sans poste.
        </div>
      ) : null}
      {previewMutation.error ? <ErrorBanner error={previewMutation.error} /> : null}
      {positionsQuery.error ? <ErrorBanner error={positionsQuery.error} /> : null}
      {/* Échec d'autosauvegarde et conflit d'écriture : rendus par l'utilitaire de brouillon. */}
      {draft.banners}

      {!hasRows ? (
        <div className="card">
          <DropZone onFile={handleFile} onDownloadSample={downloadSample} fields={csvColumns} />
        </div>
      ) : (
        <div className="card">
          <div className="card-header">
            <h2>
              {rows.length} ligne(s){" "}
              {counts.ready > 0 ? (
                <Badge variant="success">{counts.ready} création(s)</Badge>
              ) : null}{" "}
              {counts.update > 0 ? (
                <Badge variant="primary">{counts.update} mise(s) à jour</Badge>
              ) : null}{" "}
              {blocking > 0 ? <Badge variant="danger">{blocking} à corriger</Badge> : null}{" "}
              {counts.skipped > 0 ? (
                <Badge variant="neutral">{counts.skipped} ignorée(s)</Badge>
              ) : null}
            </h2>
            <span className="text-muted">{isStale ? "Vérification…" : null}</span>
          </div>

          <ColumnsPanel
            mappedColumns={mappedColumns}
            ignoredColumns={ignoredColumns}
            missingFields={missingFields}
            fieldByKey={columnByKey}
          />

          {validationMessage ? (
            <div className="card-controls">
              <div className="alert alert-error">{validationMessage}</div>
            </div>
          ) : null}

          <div className="card-controls import-controls">
            <input
              type="search"
              placeholder="Rechercher par nom ou e-mail…"
              aria-label="Rechercher par nom ou e-mail"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                // Ce que montrent les filtres change : la sélection, qui désignait ce qu'ils
                // montraient, ne vaut plus (comme sur la liste des membres).
                clearSelection();
              }}
            />
            <select
              aria-label="Filtrer par état"
              value={stateFilter}
              onChange={(e) => {
                setStateFilter(e.target.value as "" | RowState);
                clearSelection();
              }}
            >
              <option value="">Tous les états ({rows.length})</option>
              {FILTER_STATES.map((state) => (
                <option key={state} value={state}>
                  {STATE_BADGE_LABEL[state]} ({counts[state]})
                </option>
              ))}
            </select>
            <ColumnPicker
              order={prefs.order}
              visible={prefs.visible}
              labelOf={(key) =>
                key === POSITION_COLUMN_KEY ? POSITION_COLUMN_LABEL : fieldByKey.get(key)?.label
              }
              onToggle={toggle}
              onReorder={reorder}
              errorCounts={errorCountByColumn}
            />
          </div>

          <div className="table-wrap">
            <table className="import-table">
              <thead>
                <tr>
                  {selectable ? (
                    <th className="col-checkbox">
                      <SelectAllCheckbox
                        checked={allSelected}
                        indeterminate={someSelected && !allSelected}
                        onChange={(checked) => setPageSelection(selectableRows, checked)}
                        ariaLabel="Sélectionner toutes les lignes affichées"
                      />
                    </th>
                  ) : null}
                  <th>État</th>
                  {columns.map((column) =>
                    column.kind === "position" ? (
                      <th
                        key={column.key}
                        title={
                          "Crée un mandat sur l'année de mandat en cours avec le poste choisi. " +
                          "« — » ne crée ni ne modifie aucun mandat. Un poste du bureau (président, " +
                          "trésorier, secrétaire général) n'a qu'un titulaire par an."
                        }
                      >
                        {POSITION_COLUMN_LABEL}
                        {mandateYear ? <span className="import-th-note">{mandateYear}</span> : null}
                      </th>
                    ) : (
                      <th key={column.key} title={column.field.help ?? undefined}>
                        {column.field.label}
                        {column.field.required ? <RequiredMark /> : null}
                      </th>
                    ),
                  )}
                  {/* Pinned to the right edge: with a wide file the actions would otherwise sit
                      past the end of a long horizontal scroll, out of reach of the line you are
                      looking at. */}
                  <th className="import-sticky import-col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => (
                  <ImportRow
                    key={row.key}
                    row={row}
                    state={states.get(row.key) ?? "ready"}
                    server={serverByKey.get(row.key)}
                    fields={fields}
                    columns={columns}
                    positionGroups={positionColumn}
                    selected={isSelected(row)}
                    onSelect={selectable ? onSelectRow : undefined}
                    onValue={setValue}
                    onMode={setMode}
                    onPosition={setPosition}
                    onRemove={removeRow}
                  />
                ))}

                {visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={2 + columns.length + (selectable ? 1 : 0)} className="text-muted">
                      Aucune ligne ne correspond aux filtres.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {/* Attribuer un poste ligne à ligne est tenable à trois, pas à cinquante : on coche
              (Maj+clic pour une plage, « tout sélectionner » pour ce que les filtres montrent)
              et on attribue d'un geste. « — » retire le poste de la sélection. */}
          <BulkActionBar
            count={selectedCount}
            onClear={clearSelection}
            label={selectedCount > 1 ? "lignes sélectionnées" : "ligne sélectionnée"}
          >
            <label className="bulk-bar-field">
              <span>Poste d'affectation</span>
              <select
                value={bulkPosition}
                onChange={(e) => setBulkPosition(e.target.value)}
                aria-label="Poste à attribuer à la sélection"
              >
                {/* Tant que rien n'est choisi, le bouton reste inactif : « retirer le poste »
                    est une action à part entière, pas ce que fait un clic distrait. */}
                <option value="">Choisir un poste…</option>
                <option value={CLEAR_POSITION_VALUE}>— (retirer le poste)</option>
                <PositionGroupOptions groups={positionColumn ?? []} />
              </select>
            </label>
            <Button
              variant="primary"
              size="sm"
              disabled={bulkPosition === ""}
              onClick={applyBulkPosition}
            >
              {bulkPosition === CLEAR_POSITION_VALUE
                ? "Retirer le poste"
                : "Attribuer à la sélection"}
            </Button>
          </BulkActionBar>
        </div>
      )}

      {draft.resumePrompt ? (
        <ResumeDraftDialog
          draft={draft.resumePrompt}
          busy={draft.restart.isPending}
          error={draft.restart.error}
          onResume={() => draft.resume(draft.resumePrompt as MemberImportDraft)}
          onRestart={() => draft.restart.mutate()}
          onQuit={() => navigate("/members")}
        />
      ) : null}

      {summaryPlan ? (
        <MemberImportSummaryDialog
          plan={summaryPlan}
          fields={fields}
          busy={commitMutation.isPending}
          error={commitMutation.error}
          // Le commit rejoue le plan CONFIRMÉ, pas les lignes brutes : chaque ligne repart
          // avec l'action que la validation avait annoncée (`expected_action`). Si la base a
          // bougé entre-temps, le serveur refuse (409 `plan_changed`) au lieu d'exécuter en
          // silence un plan que personne n'a validé.
          onConfirm={() =>
            commitMutation.mutate({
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

      {confirmQuit ? (
        <ConfirmDialog
          title="Quitter l'import"
          danger={false}
          confirmLabel="Quitter"
          message="Le brouillon reste enregistré : vous pourrez reprendre l'import au même point en rouvrant l'utilitaire. Aucun membre n'a été créé."
          busy={draft.quit.isPending}
          error={draft.quit.error}
          onConfirm={() => draft.quit.mutate()}
          onCancel={() => {
            setConfirmQuit(false);
            draft.quit.reset();
          }}
        />
      ) : null}

      {confirmCancel ? (
        <ConfirmDialog
          title="Annuler l'import"
          confirmLabel="Annuler l'import"
          message="Le brouillon sera définitivement supprimé et aucun membre ne sera créé. Les membres déjà enregistrés ne sont pas affectés."
          busy={draft.restart.isPending}
          error={draft.restart.error}
          onConfirm={() =>
            draft.restart.mutate(undefined, {
              onSuccess: () => navigate("/members"),
            })
          }
          onCancel={() => setConfirmCancel(false)}
        />
      ) : null}
    </div>
  );
}

const BADGE_VARIANT: Record<RowState, "success" | "primary" | "warning" | "danger" | "neutral"> = {
  pending: "neutral",
  ready: "success",
  update: "primary",
  duplicate: "warning",
  invalid: "danger",
  skipped: "neutral",
};

/**
 * One line of the import table.
 *
 * Extracted and memoised for one reason: without it, typing a single character re-rendered the
 * whole table — five hundred lines and their several thousand inputs — because `setRows` hands
 * back a new array and the row's JSX was inline in the page's `map`. Measured at 500 lines, a
 * keystroke went from tens of milliseconds to about one.
 *
 * Which is why every prop below is either a primitive or an identity-stable value: `row` (only
 * the edited one is a new object), `state`, `server` (rebuilt only when a validation lands), the
 * memoised field lists and the `useCallback`-stable handlers. Add a prop rebuilt on each render
 * — an object literal, an inline arrow — and the memoisation silently stops working.
 *
 * The field errors are therefore computed *here* rather than passed down: the page keeps its own
 * map of them (it needs the counters and the « état » filter), but that map hands out a fresh
 * object per row on every keystroke, which as a prop would defeat the whole thing. Running the
 * same pure check twice costs a fraction of a millisecond over the entire table; re-rendering it
 * costs fifty.
 */
const ImportRow = memo(function ImportRow({
  row,
  state,
  server,
  fields,
  columns,
  positionGroups,
  selected,
  onSelect,
  onValue,
  onMode,
  onPosition,
  onRemove,
}: {
  row: MemberImportRowIn;
  state: RowState;
  server: MemberImportRowOut | undefined;
  fields: MemberImportFieldSpec[];
  /** Les colonnes mobiles, dans l'ordre choisi — poste d'affectation compris. */
  columns: ImportColumn[];
  /** `null` hides the « poste d'affectation » column. */
  positionGroups: PositionGroup[] | null;
  selected: boolean;
  /** `undefined` : pas de colonne de sélection (elle suit celle du poste d'affectation). */
  onSelect?: (row: MemberImportRowIn, extendRange: boolean) => void;
  onValue: (key: string, field: string, value: string) => void;
  onMode: (key: string, mode: MemberImportMode) => void;
  onPosition: (key: string, positionId: string) => void;
  onRemove: (key: string) => void;
}) {
  const errors: Record<string, string> = {
    ...(row.mode === "skip" ? {} : validateRow(row.values, fields)),
    ...(server?.field_errors ?? {}),
  };
  const positionError = server?.position_error ?? null;
  const skipped = row.mode === "skip";

  return (
    <tr className={`import-row-${state}${selected ? " is-selected" : ""}`}>
      {onSelect ? (
        <td className="col-checkbox">
          <RowCheckbox
            checked={selected}
            onToggle={(extendRange) => onSelect(row, extendRange)}
            label={`Sélectionner ${row.values.email || "cette ligne"}`}
            disabled={skipped}
            disabledReason="Ligne ignorée : elle ne reçoit pas de poste."
          />
        </td>
      ) : null}
      <td className="import-col-state">
        <Badge variant={BADGE_VARIANT[state]} title={STATE_LABEL[state]}>
          {STATE_BADGE_LABEL[state]}
        </Badge>
        {/* The badge already says « Mise à jour »; all this line has left to say is *which*
            fiche the row lands on. A sentence would wrap three times in a column this narrow —
            the arrow says « vers » and the full wording stays one hover away. */}
        {server?.existing ? (
          <p
            className="import-row-target"
            title={`Complète la fiche de ${server.existing.label} : cette adresse est déjà enregistrée. Les cellules vides du fichier ne modifient rien.`}
          >
            <ArrowRightIcon size={12} />
            <Link to={`/members/${server.existing.id}`}>{server.existing.label}</Link>
          </p>
        ) : null}
        {server?.errors.map((error) => (
          <p key={error} className="import-cell-error">
            {error}
          </p>
        ))}
      </td>

      {columns.map((column) =>
        column.kind === "field" ? (
          <td key={column.key} className={errors[column.key] ? "is-invalid" : undefined}>
            <CellInput
              field={column.field}
              value={row.values[column.key] ?? ""}
              disabled={skipped}
              onChange={(value) => onValue(row.key, column.key, value)}
            />
            {errors[column.key] ? <p className="import-cell-error">{errors[column.key]}</p> : null}
            {server?.conflicts
              .filter((conflict) => conflict.field === column.key)
              .map((conflict) => (
                <p key={conflict.field} className="import-row-messages">
                  Actuellement : {displayValueOrEmpty(conflict.field, conflict.current)}
                </p>
              ))}
          </td>
        ) : positionGroups ? (
          <td
            key={column.key}
            className={`import-col-position${positionError ? " is-invalid" : ""}`}
          >
            <PositionSelect
              value={row.position_id ?? ""}
              fileName={row.position_name ?? null}
              groups={positionGroups}
              knownName={server?.position ?? null}
              disabled={skipped}
              onChange={(value) => onPosition(row.key, value)}
            />
            {positionError ? <p className="import-cell-error">{positionError}</p> : null}
            {/* What the member holds this year — the error above already names it. */}
            {server?.current_position && !positionError ? (
              <p className="import-row-messages">
                {server.mandate_action === "unchanged"
                  ? "Déjà à ce poste cette année"
                  : `Actuellement : ${server.current_position}`}
              </p>
            ) : null}
          </td>
        ) : null,
      )}

      <td className="import-sticky import-col-actions">
        <div className="import-actions">
          <Button
            size="sm"
            onClick={() => onMode(row.key, skipped ? "import" : "skip")}
            title={
              skipped
                ? "Réintégrer la ligne dans l'import"
                : "Exclure la ligne de l'import (elle reste affichée)"
            }
          >
            {skipped ? "Réintégrer" : "Ignorer"}
          </Button>
          <DeleteButton label="cette ligne" onClick={() => onRemove(row.key)} />
        </div>
      </td>
    </tr>
  );
});

/** One editable cell, shaped by the field's kind (date picker, controlled list, plain text). */
function CellInput({
  field,
  value,
  disabled,
  onChange,
}: {
  field: MemberImportFieldSpec;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  if (field.kind === "enum") {
    const options = field.options ?? [];
    // A value no option carries would otherwise render as a *blank* select: the cell would look
    // empty while holding something, and the admin would read « Valeur invalide » under a field
    // they see nothing wrong with. So the offending value gets an option of its own — the same
    // reasoning as the date below, which falls back to a text input rather than blank out. It is
    // shown verbatim: an unknown code has no wording, and inventing one would hide the problem.
    const unknown = value !== "" && !options.includes(value);
    return (
      <select
        aria-label={field.label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">—</option>
        {unknown ? <option value={value}>{value}</option> : null}
        {options.map((option) => (
          // The option's value stays the stored code — it is what the commit sends back — while
          // the admin reads « Mme », as everywhere else in the application.
          <option key={option} value={option}>
            {displayValue(field.key, option)}
          </option>
        ))}
      </select>
    );
  }

  // A date the file wrote in another format (04/05/1999) cannot be shown by a date picker —
  // it would silently blank out. Fall back to a text input so the admin sees, and can fix,
  // exactly what the file contained.
  const isoDate = value === "" || /^\d{4}-\d{2}-\d{2}$/.test(value);
  const type = field.kind === "date" && isoDate ? "date" : "search";

  return (
    <input
      type={type}
      // Sur mobile, le clavier de l'e-mail porte « @ » et « . » sans passer par les symboles.
      inputMode={field.kind === "email" ? "email" : undefined}
      aria-label={field.label}
      value={value}
      disabled={disabled}
      placeholder={field.kind === "date" ? "AAAA-MM-JJ" : undefined}
      onChange={(e) => onChange(e.target.value)}
      {...NO_AUTOFILL}
    />
  );
}

/** The positions as `<optgroup>`s by pole: shared by each line's menu and the bulk bar's, so
 * both always offer the same list with the same labels. */
function PositionGroupOptions({ groups }: { groups: PositionGroup[] }) {
  return (
    <>
      {groups.map((group) => (
        <optgroup key={group.pole} label={group.poleName}>
          {group.positions.map((position) => (
            <option key={position.id} value={position.id}>
              {position.name}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

/** Option value standing for the file's unmatched « Poste » cell (never a position id). */
const FILE_CELL_VALUE = "__file__";

/**
 * The « poste d'affectation » of one line: « — » (neutral, no mandate touched) or a position,
 * grouped by pole. A value no option carries — a position deleted since the draft was saved, or
 * the list not loaded — keeps an option of its own, named by the server when it can, rather than
 * blanking the select into a « — » it does not hold (same reasoning as `CellInput`).
 */
function PositionSelect({
  value,
  fileName,
  groups,
  knownName,
  disabled,
  onChange,
}: {
  value: string;
  /** The file's « Poste » cell, when it matched no position the menu offers. */
  fileName: string | null;
  groups: PositionGroup[];
  knownName: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  // A cell that matched nothing is shown as written — never as « — », which would claim the line
  // creates no mandate while the server is about to resolve, or refuse, that name.
  const selected = value === "" && fileName !== null ? FILE_CELL_VALUE : value;
  const unknown =
    value !== "" && !groups.some((group) => group.positions.some((p) => p.id === value));
  return (
    <select
      aria-label="Poste d'affectation"
      value={selected}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === FILE_CELL_VALUE ? "" : e.target.value)}
    >
      <option value="">—</option>
      {selected === FILE_CELL_VALUE ? (
        <option value={FILE_CELL_VALUE}>{knownName ?? `« ${fileName} »`}</option>
      ) : null}
      {unknown ? <option value={value}>{knownName ?? "Poste inconnu"}</option> : null}
      <PositionGroupOptions groups={groups} />
    </select>
  );
}

/** What the file gave us, what we ignored, and what stays empty — stated up front. */
function ColumnsPanel({
  mappedColumns,
  ignoredColumns,
  missingFields,
  fieldByKey,
}: {
  mappedColumns: Record<string, string>;
  ignoredColumns: string[];
  missingFields: MemberImportFieldSpec[];
  fieldByKey: Map<string, MemberImportFieldSpec>;
}) {
  return (
    <div className="import-columns">
      <section>
        <h4>Colonnes reconnues</h4>
        <ul>
          {Object.entries(mappedColumns).map(([header, key]) => (
            <li key={header}>
              <Badge
                variant="success"
                title={`Renseigne le champ « ${fieldByKey.get(key)?.label} »`}
              >
                {header} <ArrowRightIcon size={12} /> {fieldByKey.get(key)?.label ?? key}
              </Badge>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h4>Colonnes ignorées</h4>
        {ignoredColumns.length === 0 ? (
          <p className="text-muted">Aucune.</p>
        ) : (
          <ul>
            {ignoredColumns.map((header) => (
              <li key={header}>
                <Badge
                  variant="neutral"
                  title="Cette colonne ne correspond à aucun champ ETIC Members : elle est simplement inutilisée."
                >
                  {header}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h4>Champs non renseignés par le fichier</h4>
        {missingFields.length === 0 ? (
          <p className="text-muted">Aucun : le fichier couvre tous les champs importables.</p>
        ) : (
          <ul>
            {missingFields.map((field) => (
              <li key={field.key}>
                <Badge
                  variant={field.required ? "danger" : "neutral"}
                  title="Vous pouvez saisir ces valeurs à la main dans le tableau."
                >
                  {field.label}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Step 1: drop the file, or fetch one of the two models. */
function DropZone({
  onFile,
  onDownloadSample,
  fields,
}: {
  onFile: (file: File) => void;
  onDownloadSample: (kind: "google" | "etic") => void;
  fields: MemberImportFieldSpec[];
}) {
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFile(file);
  }

  return (
    <>
      <div
        className={`import-dropzone${over ? " is-over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={handleDrop}
      >
        <span className="import-dropzone-icon">
          <UploadIcon size={40} />
        </span>
        <h3>Glissez votre fichier CSV ici</h3>
        <p>
          Deux formats sont acceptés : celui de l'import en masse d'utilisateurs Google Workspace,
          et le format complet propre à ETIC Members. Les colonnes inconnues sont ignorées, jamais
          bloquantes.
        </p>
        <div className="import-actions">
          <Button variant="primary" className="btn-icon" onClick={() => inputRef.current?.click()}>
            <FileIcon />
            Choisir un fichier
          </Button>
        </div>
        <div className="import-samples">
          <Button
            className="btn-icon"
            onClick={() => onDownloadSample("etic")}
            title="Toutes les informations d'un membre, avec des colonnes explicites. Pour ETIC Members uniquement."
          >
            <DownloadIcon />
            Exemple ETIC Members (tous les champs)
          </Button>
          <Button
            className="btn-icon"
            onClick={() => onDownloadSample("google")}
            title="Le modèle Google Workspace, importable tel quel dans la console Google comme dans ETIC Members."
          >
            <DownloadIcon />
            Exemple Google Workspace
          </Button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          name="member-import-file"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFile(file);
            e.target.value = "";
          }}
        />
      </div>

      <div className="import-columns">
        <section>
          <h4>Champs importables</h4>
          <ul>
            {fields.map((field) => (
              <li key={field.key}>
                <Badge
                  variant={field.required ? "primary" : "neutral"}
                  title={field.help ?? undefined}
                >
                  {field.label}
                  {field.required ? " (obligatoire)" : ""}
                </Badge>
              </li>
            ))}
          </ul>
          <p className="help-text">
            <strong>Exemple ETIC Members</strong> : une colonne par champ ci-dessus, avec des
            en-têtes explicites. C'est le seul modèle qui couvre tout — la date de naissance, le
            statut, les identifiants HubSpot / Slack et le poste n'existent pas chez Google. La
            colonne « Poste » attend le nom exact d'un poste (page Pôles et postes) : elle
            pré-remplit le poste d'affectation de la ligne.
          </p>
          <p className="help-text">
            <strong>Exemple Google Workspace</strong> : le modèle de l'import en masse, à la colonne
            près. Le même fichier crée les comptes Google des nouvelles recrues <em>et</em> les
            importe ici — mais il ne peut pas porter les champs que Google ne connaît pas
            (saisissez-les dans le tableau après l'analyse). N'y ajoutez pas de colonne : Google
            refuse un fichier dont il ne reconnaît pas les en-têtes.
          </p>
        </section>
      </div>
    </>
  );
}

/**
 * Shown when a stored draft exists on opening: resume it (« reprendre au même point »),
 * restart from scratch, or leave.
 */
function ResumeDraftDialog({
  draft,
  busy,
  error,
  onResume,
  onRestart,
  onQuit,
}: {
  draft: MemberImportDraft;
  busy: boolean;
  error: unknown;
  onResume: () => void;
  onRestart: () => void;
  onQuit: () => void;
}) {
  // A committed import has nothing left to resume: its rows were dropped with the personal data
  // they carried, once the members they describe existed in their own table.
  const completed = draft.completed_at !== null;
  const rowCount = draft.payload.rows?.length ?? 0;
  const author = draft.updated_by_label;
  const when = new Date(draft.updated_at).toLocaleString("fr-FR", {
    dateStyle: "long",
    timeStyle: "short",
  });

  return (
    <Modal
      title={completed ? "Import déjà enregistré" : "Import en cours"}
      onClose={onQuit}
      footer={
        <>
          <Button onClick={onQuit} disabled={busy}>
            Quitter
          </Button>
          <Button variant="danger" onClick={onRestart} disabled={busy}>
            {busy ? "…" : completed ? "Commencer un nouvel import" : "Repartir de zéro"}
          </Button>
          {completed ? null : (
            <Button variant="primary" onClick={onResume} disabled={busy}>
              Reprendre au même point
            </Button>
          )}
        </>
      }
    >
      {error ? (
        <div className="alert alert-error">Échec de la suppression du brouillon.</div>
      ) : null}
      {completed ? (
        <>
          <p>
            L'import
            {draft.file_name ? ` du fichier « ${draft.file_name} »` : ""} a été mené à son terme et
            enregistré le {when}
            {author ? ` par ${author}` : ""}.
          </p>
          <p>
            Les membres qu'il décrivait existent désormais dans leur propre fiche : le contenu du
            tableau, lui, n'a pas été conservé.
          </p>
          <p>Vous pouvez commencer un nouvel import à partir d'un autre fichier.</p>
        </>
      ) : (
        <>
          <p>
            Un import
            {draft.file_name ? ` du fichier « ${draft.file_name} »` : ""} est en cours ({rowCount}{" "}
            ligne(s)), modifié pour la dernière fois le {when}
            {author ? ` par ${author}` : ""}.
          </p>
          {/* The draft is a single shared row: two admins preparing an import at the same time
              overwrite one another. Naming the last author is what lets the second one notice. */}
          <p>
            Vous pouvez reprendre le tableau au même point, ou repartir de zéro (le brouillon sera
            supprimé — les membres déjà enregistrés ne sont pas affectés).
          </p>
        </>
      )}
    </Modal>
  );
}
