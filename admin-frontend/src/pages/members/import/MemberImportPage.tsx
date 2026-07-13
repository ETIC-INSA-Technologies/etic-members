import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../../api/client";
import { membersApi } from "../../../api/members";
import { useMemberImportDraft, useMemberImportSchema } from "../../../hooks/useMemberImport";
import { useColumnPrefs } from "../../../hooks/useColumnPrefs";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import { useDraftUtility } from "../../../hooks/useDraftUtility";
import { useAuth } from "../../../auth/AuthContext";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { DeleteButton } from "../../../components/DeleteButton";
import { ColumnPicker } from "../../../components/ColumnPicker";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { ArrowRightIcon, DownloadIcon, FileIcon, UploadIcon } from "../../../components/Icons";
import { Modal } from "../../../components/Modal";
import { PageHeader } from "../../../components/PageHeader";
import { QueryBoundary } from "../../../components/QueryBoundary";
import { RequiredMark } from "../../../components/RequiredMark";
import { NO_AUTOFILL } from "../../../utils/noAutofill";
import { MAX_FILE_BYTES, mapColumns, parseCsv, readCsvFile, rowValues, toCsv } from "./csv";
import { duplicateKeys, duplicateSignature, rowSignature, validateRow } from "./validate";
import { MemberImportSummaryDialog } from "./MemberImportSummaryDialog";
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
} from "../../../types/api";

// --- Row state -------------------------------------------------------------------------

/**
 * Visual state of a line, also used by the « état » filter and by the counters.
 *
 * `ready` and `update` are not a choice the admin makes: the e-mail is the member's unique
 * identifier, so a line whose address is already in base updates that member and any other
 * creates one. The state only *reports* which of the two the commit will do.
 *
 * Which is precisely why `pending` exists. Only the server can tell the two apart — it alone knows
 * who is already in base — so until its verdict lands, the line does not know what it will do, and
 * must not pretend otherwise. Falling back to `ready` (green, « Création ») was a lie: a line about
 * to complete Camille Durand's record announced that it would create a new member.
 */
type RowState = "pending" | "ready" | "update" | "duplicate" | "invalid" | "skipped";

/** Spelled out in the « état » filter, where there is room and the wording must be unambiguous. */
const STATE_LABEL: Record<RowState, string> = {
  pending: "En cours de vérification",
  ready: "Nouveau membre à créer",
  update: "Mise à jour d'un membre existant",
  duplicate: "Doublon dans le fichier",
  invalid: "Ligne invalide",
  skipped: "Ligne ignorée",
};

/**
 * One word per state for the in-table badge: the full wording stays one hover away (the badge's
 * title) and in the filter, and the row's colour carries the meaning anyway.
 */
const STATE_BADGE_LABEL: Record<RowState, string> = {
  pending: "Vérification…",
  ready: "Création",
  update: "Mise à jour",
  duplicate: "Doublon",
  invalid: "Invalide",
  skipped: "Ignorée",
};

let rowSeq = 0;
function nextRowKey(): string {
  rowSeq += 1;
  return `row-${Date.now().toString(36)}-${rowSeq}`;
}

// --- Page ------------------------------------------------------------------------------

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
  const draftQuery = useMemberImportDraft();
  const fields = schema.fields;
  const fieldByKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);

  // --- Working state -------------------------------------------------------------------
  const [rows, setRows] = useState<MemberImportRowIn[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  // Recognised CSV headers -> ETIC field, and the headers the file carries but we ignore.
  const [mappedColumns, setMappedColumns] = useState<Record<string, string>>({});
  const [ignoredColumns, setIgnoredColumns] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);

  const filledByFile = useMemo(() => new Set(Object.values(mappedColumns)), [mappedColumns]);
  const missingFields = useMemo(
    () => fields.filter((f) => !filledByFile.has(f.key)),
    [fields, filledByFile],
  );

  // --- Brouillon serveur ------------------------------------------------------------------
  // Reprise à l'ouverture, autosauvegarde (débouncée, dédupliquée, sérialisée, versionnée),
  // sortie qui attend l'écriture, conflit d'écriture : tout est dans useDraftUtility, partagé
  // mot pour mot avec l'utilitaire de passation. Un tableau vide n'est pas un brouillon qui
  // vaille d'être stocké : rien n'est écrit avant qu'un fichier ait été lu.
  const hasRows = rows.length > 0;

  const applyDraft = useCallback((stored: MemberImportDraft) => {
    setRows(
      (stored.payload.rows ?? []).map((row) => ({
        key: row.key || nextRowKey(),
        // A draft saved back when the admin picked « créer » / « mettre à jour » by hand
        // carries those modes: they are now derived, so anything but « ignorer » imports.
        mode: row.mode === "skip" ? "skip" : "import",
        values: row.values ?? {},
      })),
    );
    setFileName(stored.file_name);
    setMappedColumns(stored.payload.mapped_columns ?? {});
    setIgnoredColumns(stored.payload.ignored_columns ?? []);
  }, []);

  const resetState = useCallback(() => {
    setRows([]);
    setFileName(null);
    setMappedColumns({});
    setIgnoredColumns([]);
  }, []);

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

  // --- Column preferences (show/hide, like the members list) ------------------------------
  // The e-mail is the key of every line: it is always shown and never offered in the picker.
  const optionalKeys = useMemo(() => fields.filter((f) => f.key !== "email").map((f) => f.key), [fields]);
  const { prefs, toggle, reorder } = useColumnPrefs("member-import-columns", optionalKeys, [
    "first_name",
    "last_name",
    "phone",
  ]);
  // Memoised because it is a prop of every (memoised) row: rebuilt on each render, this array
  // alone would make all of them re-render at every keystroke.
  const visibleFields = useMemo(
    () =>
      prefs.order
        .filter((key) => prefs.visible.includes(key))
        .map((key) => fieldByKey.get(key))
        .filter((f): f is MemberImportFieldSpec => f !== undefined),
    [prefs.order, prefs.visible, fieldByKey],
  );

  // --- Reading the file --------------------------------------------------------------------

  async function handleFile(file: File) {
    setFileError(null);
    // `accept` only constrains the file picker — a drag-and-drop bypasses it entirely. Without
    // this, dropping the .xlsx sitting next to the .csv would decode to binary noise and fail
    // several steps later with a puzzling « aucune colonne d'e-mail reconnue ».
    if (!/\.csv$/i.test(file.name)) {
      setFileError(
        `« ${file.name} » n'est pas un fichier CSV. Depuis un tableur, utilisez « Enregistrer sous » ` +
          "puis choisissez le format CSV.",
      );
      return;
    }
    // Checked before reading a single byte: the row cap only speaks once the file is decoded
    // and parsed, which on a huge (or simply wrong) file means freezing the tab first.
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

    const mapping = mapColumns(headers, fields);
    if (!mapping.recognised.some((c) => c.field === "email")) {
      setFileError(
        "Aucune colonne d'adresse e-mail reconnue. L'e-mail identifie chaque membre : la colonne " +
          "« Email Address » du format Google est obligatoire.",
      );
      return;
    }

    setRows(
      dataRows.map((cells) => ({
        key: nextRowKey(),
        mode: "import" as const,
        values: rowValues(cells, mapping, fields),
      })),
    );
    setFileName(file.name);
    setMappedColumns(
      Object.fromEntries(mapping.recognised.map((column) => [column.header, column.field])),
    );
    setIgnoredColumns(mapping.ignored);
    // Show every column the file actually fills, so nothing imported stays out of sight.
    // De-duplicated: several columns may feed one field (Mobile + Work Phone), and toggling
    // the same key twice would hide it again.
    for (const key of new Set(mapping.recognised.map((column) => column.field))) {
      if (key !== "email" && !prefs.visible.includes(key)) toggle(key);
    }
  }

  /**
   * The two models are different files on purpose (see the API's schema response): the
   * Google one is the bulk-upload template verbatim, so the same file creates the Google
   * accounts *and* imports here — but Google has no column for a birth date, a status or
   * the external ids. The ETIC one covers every importable field, and is for us only.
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
    link.download = google
      ? "modele-import-membres-google.csv"
      : "modele-import-membres-etic.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  // --- Row edition ---------------------------------------------------------------------------

  // These three are the props of a memoised row, so their identity has to be stable: a fresh
  // closure on every render would re-render all 500 lines at every keystroke, which is exactly
  // what the memoisation is there to prevent. Hence `useCallback` + the functional `setRows`,
  // which needs no dependency on the current rows.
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

  const removeRow = useCallback((key: string) => {
    setRows((prev) => prev.filter((row) => row.key !== key));
  }, []);

  // --- Validation ----------------------------------------------------------------------------
  // Two layers: instant client-side checks while typing (formats, lengths, duplicates inside
  // the file), and the authoritative server validation — the only one that knows about the
  // members already in base — replayed on a debounce and again at commit time.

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
  const planRequest: MemberImportPlanRequest = useMemo(
    () => ({ rows, file_name: fileName }),
    [rows, fileName],
  );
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
   */
  const validationQuery = useQuery({
    queryKey: ["member-import-validate", debouncedRowsJson],
    queryFn: () =>
      membersApi.validateImport({ rows: JSON.parse(debouncedRowsJson) as MemberImportRowIn[] }),
    // Sur la valeur débouncée, pas sur `rows` : sinon la toute première fenêtre de debounce
    // enverrait une validation du tableau vide, celui d'avant la lecture du fichier.
    enabled: initialized && debouncedRowsJson !== "[]",
    // Le contenu des lignes est la clé : une réponse ne peut pas se périmer sans changer de clé.
    staleTime: Infinity,
  });

  // « Vérification… » : une réponse est en route, ou la dernière ne porte pas sur le tableau
  // affiché. C'est un état de la *page*, pas des lignes — voir juste en dessous.
  const isStale = hasRows && (debouncedRowsJson !== rowsJson || validationQuery.data === undefined);

  /**
   * Le verdict est périmé **ligne par ligne**, pas en bloc.
   *
   * Jeter tout le verdict parce qu'une cellule a changé faisait mentir le tableau pendant les
   * 700 ms du debounce : chaque ligne « Mise à jour » repassait à « Création », le membre existant
   * qu'elle complète disparaissait, et les 500 lignes se re-rendaient deux fois par salve de
   * frappe. Or ce que le serveur dit d'une ligne ne dépend que d'elle — sauf les doublons, qui
   * dépendent des e-mails et des modes du fichier. D'où les deux signatures (voir `validate.ts`) :
   * corriger un téléphone ne périme que cette ligne-là.
   */
  const validated = useMemo(() => {
    const plan = validationQuery.data;
    if (plan === undefined) return null;
    const sent = JSON.parse(debouncedRowsJson) as MemberImportRowIn[];
    return {
      rows: new Map(plan.rows.map((row) => [row.key, row])),
      signatures: new Map(sent.map((row) => [row.key, rowSignature(row)])),
      duplicates: duplicateSignature(sent),
    };
  }, [validationQuery.data, debouncedRowsJson]);

  const currentDuplicateSignature = useMemo(() => duplicateSignature(rows), [rows]);

  const serverRow = useCallback(
    (row: MemberImportRowIn): MemberImportRowOut | undefined => {
      if (validated === null || validated.duplicates !== currentDuplicateSignature) return undefined;
      if (validated.signatures.get(row.key) !== rowSignature(row)) return undefined;
      return validated.rows.get(row.key);
    },
    [validated, currentDuplicateSignature],
  );

  function rowState(row: MemberImportRowIn): RowState {
    if (row.mode === "skip") return "skipped";
    if (Object.keys(clientErrors.get(row.key) ?? {}).length > 0) return "invalid";
    if (duplicates.has(row.key)) return "duplicate";

    const server = serverRow(row);
    // No verdict for this line yet: it cannot be announced as a creation — only the server knows
    // whether the address is already in base, and answering « Création » before it has spoken is
    // the one thing this state exists to avoid.
    if (!server) return "pending";
    if (Object.keys(server.field_errors).length > 0 || server.errors.length > 0) return "invalid";
    // The server matched the e-mail against the database: it, not the admin, decides.
    return server.existing ? "update" : "ready";
  }

  const states = useMemo(() => {
    const map = new Map<string, RowState>();
    for (const row of rows) map.set(row.key, rowState(row));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, clientErrors, duplicates, serverRow]);

  const counts = useMemo(() => {
    const tally = { pending: 0, ready: 0, update: 0, duplicate: 0, invalid: 0, skipped: 0 };
    for (const state of states.values()) tally[state] += 1;
    return tally;
  }, [states]);

  const blocking = counts.duplicate + counts.invalid;
  // A line still being checked counts as importable: it is not *known* to be a problem, and the
  // « Enregistrer » button revalidates the whole table against the database anyway — the server,
  // not this tally, is what decides whether the import may run.
  const importable = counts.ready + counts.update + counts.pending;
  const readyToSave = rows.length > 0 && blocking === 0 && importable > 0;

  // --- Filters --------------------------------------------------------------------------------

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

  // --- Preview / commit -------------------------------------------------------------------------

  const [summaryPlan, setSummaryPlan] = useState<MemberImportPreviewResponse | null>(null);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [committed, setCommitted] = useState<MemberImportCommitResponse | null>(null);

  // The « Enregistrer » button revalidates against the live database, then shows the recap:
  // what is confirmed is exactly the plan the commit will re-run.
  const previewMutation = useMutation({
    mutationFn: (request: MemberImportPlanRequest) => membersApi.validateImport(request),
    onSuccess: (data, variables) => {
      // Le récapitulatif et le tableau parlent alors des mêmes lignes : on alimente le cache de
      // la validation avec cette réponse fraîche, plutôt que de la laisser refaire un tour.
      queryClient.setQueryData(
        ["member-import-validate", JSON.stringify(variables.rows)],
        data,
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
      {previewMutation.error ? <ErrorBanner error={previewMutation.error} /> : null}
      {/* Échec d'autosauvegarde et conflit d'écriture : rendus par l'utilitaire de brouillon. */}
      {draft.banners}

      {!hasRows ? (
        <div className="card">
          <DropZone onFile={handleFile} onDownloadSample={downloadSample} fields={fields} />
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
            fieldByKey={fieldByKey}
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
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              aria-label="Filtrer par état"
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value as "" | RowState)}
            >
              <option value="">Tous les états ({rows.length})</option>
              {(Object.keys(STATE_LABEL) as RowState[]).map((state) => (
                <option key={state} value={state}>
                  {STATE_LABEL[state]} ({counts[state]})
                </option>
              ))}
            </select>
            <ColumnPicker
              order={prefs.order}
              visible={prefs.visible}
              labelOf={(key) => fieldByKey.get(key)?.label}
              onToggle={toggle}
              onReorder={reorder}
            />
          </div>

          <div className="table-wrap">
            <table className="import-table">
              <thead>
                <tr>
                  <th>État</th>
                  <th>
                    E-mail
                    <RequiredMark />
                  </th>
                  {visibleFields.map((field) => (
                    <th key={field.key} title={field.help ?? undefined}>
                      {field.label}
                      {field.required ? <RequiredMark /> : null}
                    </th>
                  ))}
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
                    server={serverRow(row)}
                    fields={fields}
                    visibleFields={visibleFields}
                    onValue={setValue}
                    onMode={setMode}
                    onRemove={removeRow}
                  />
                ))}

                {visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={3 + visibleFields.length} className="text-muted">
                      Aucune ligne ne correspond aux filtres.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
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
                expected_action: row.action,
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
        <Modal
          title="Import terminé"
          onClose={() => navigate("/members")}
          footer={
            <Button variant="primary" onClick={() => navigate("/members")}>
              Retour aux membres
            </Button>
          }
        >
          <p>
            <strong>{committed.created}</strong> membre(s) créé(s)
            {committed.updated > 0 ? (
              <>
                {" "}
                et <strong>{committed.updated}</strong> membre(s) existant(s) mis à jour
              </>
            ) : null}
            . Leur compte Google sera lié automatiquement à leur première connexion.
          </p>
          {committed.skipped_rows.length > 0 ? (
            <div className="handover-summary-section">
              <h3>
                Lignes non importées <Badge>{committed.skipped_rows.length}</Badge>
              </h3>
              <ul>
                {committed.skipped_rows.map((row) => (
                  <li key={`${row.email}-${row.reason}`}>
                    <strong>{row.email ?? "(sans e-mail)"}</strong> — {row.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Modal>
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
            draft.restart.mutate(undefined, { onSuccess: () => navigate("/members") })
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

// --- Sub-components ------------------------------------------------------------------------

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
  visibleFields,
  onValue,
  onMode,
  onRemove,
}: {
  row: MemberImportRowIn;
  state: RowState;
  server: MemberImportRowOut | undefined;
  fields: MemberImportFieldSpec[];
  visibleFields: MemberImportFieldSpec[];
  onValue: (key: string, field: string, value: string) => void;
  onMode: (key: string, mode: MemberImportMode) => void;
  onRemove: (key: string) => void;
}) {
  const errors: Record<string, string> = {
    ...(row.mode === "skip" ? {} : validateRow(row.values, fields)),
    ...(server?.field_errors ?? {}),
  };
  const skipped = row.mode === "skip";

  return (
    <tr className={`import-row-${state}`}>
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

      <td className={errors.email ? "is-invalid" : undefined}>
        <input
          type="search"
          inputMode="email"
          aria-label="E-mail"
          value={row.values.email ?? ""}
          onChange={(e) => onValue(row.key, "email", e.target.value)}
          disabled={skipped}
          {...NO_AUTOFILL}
        />
        {errors.email ? <p className="import-cell-error">{errors.email}</p> : null}
      </td>

      {visibleFields.map((field) => (
        <td key={field.key} className={errors[field.key] ? "is-invalid" : undefined}>
          <CellInput
            field={field}
            value={row.values[field.key] ?? ""}
            disabled={skipped}
            onChange={(value) => onValue(row.key, field.key, value)}
          />
          {errors[field.key] ? <p className="import-cell-error">{errors[field.key]}</p> : null}
          {server?.conflicts
            .filter((conflict) => conflict.field === field.key)
            .map((conflict) => (
              <p key={conflict.field} className="import-row-messages">
                Actuellement : {conflict.current ?? "vide"}
              </p>
            ))}
        </td>
      ))}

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
    return (
      <select
        aria-label={field.label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">—</option>
        {(field.options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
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
      aria-label={field.label}
      value={value}
      disabled={disabled}
      placeholder={field.kind === "date" ? "AAAA-MM-JJ" : undefined}
      onChange={(e) => onChange(e.target.value)}
      {...NO_AUTOFILL}
    />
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
              <Badge variant="success" title={`Renseigne le champ « ${fieldByKey.get(key)?.label} »`}>
                {header} → {fieldByKey.get(key)?.label ?? key}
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
            statut et les identifiants HubSpot / Slack n'existent pas chez Google.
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
      {error ? <div className="alert alert-error">Échec de la suppression du brouillon.</div> : null}
      {completed ? (
        <>
          <p>
            L'import{draft.file_name ? ` du fichier « ${draft.file_name} »` : ""} a été mené à son
            terme et enregistré le {when}
            {author ? ` par ${author}` : ""}. Les membres qu'il décrivait existent désormais dans
            leur propre fiche : le contenu du tableau, lui, n'a pas été conservé.
          </p>
          <p>Vous pouvez commencer un nouvel import à partir d'un autre fichier.</p>
        </>
      ) : (
        <>
          <p>
            Un import{draft.file_name ? ` du fichier « ${draft.file_name} »` : ""} est en cours (
            {rowCount} ligne(s)), modifié pour la dernière fois le {when}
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
