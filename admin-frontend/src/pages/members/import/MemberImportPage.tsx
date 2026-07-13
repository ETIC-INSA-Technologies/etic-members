import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { membersApi } from "../../../api/members";
import { useMemberImportDraft, useMemberImportSchema } from "../../../hooks/useMemberImport";
import { useColumnPrefs } from "../../../hooks/useColumnPrefs";
import { useDraftAutosave } from "../../../hooks/useDraftAutosave";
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
import { duplicateKeys, validateRow } from "./validate";
import { MemberImportSummaryDialog } from "./MemberImportSummaryDialog";
import type {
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
 */
type RowState = "ready" | "update" | "duplicate" | "invalid" | "skipped";

/** Spelled out in the « état » filter, where there is room and the wording must be unambiguous. */
const STATE_LABEL: Record<RowState, string> = {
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
  const [initialized, setInitialized] = useState(false);
  const [resumePrompt, setResumePrompt] = useState<MemberImportDraft | null>(null);
  const [rows, setRows] = useState<MemberImportRowIn[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  // Recognised CSV headers -> ETIC field, and the headers the file carries but we ignore.
  const [mappedColumns, setMappedColumns] = useState<Record<string, string>>({});
  const [ignoredColumns, setIgnoredColumns] = useState<string[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);

  const filledByFile = useMemo(() => new Set(Object.values(mappedColumns)), [mappedColumns]);
  const missingFields = fields.filter((f) => !filledByFile.has(f.key));

  // --- Initialisation: fresh start or resume the stored draft ---------------------------
  useEffect(() => {
    if (initialized || draftQuery.data === undefined) return;
    const draft = draftQuery.data.draft;
    if (draft) setResumePrompt(draft);
    else setInitialized(true);
  }, [initialized, draftQuery.data]);

  // --- Draft autosave -------------------------------------------------------------------
  // Saved in the background as the table is corrected; the rules (debounce, dedup, silent
  // failure, beforeunload guard) live in the hook, shared with the mandate handover. An
  // empty table is not a draft worth storing: nothing is saved before a file is read.
  const hasRows = rows.length > 0;
  const draftAutosave = useDraftAutosave<MemberImportDraftPayload>({
    payload:
      initialized && hasRows
        ? { rows, mapped_columns: mappedColumns, ignored_columns: ignoredColumns }
        : null,
    save: (payload) => membersApi.saveImportDraft(fileName, payload),
  });

  function resumeDraft(draft: MemberImportDraft) {
    setRows(
      (draft.payload.rows ?? []).map((row) => ({
        key: row.key || nextRowKey(),
        // A draft saved back when the admin picked « créer » / « mettre à jour » by hand
        // carries those modes: they are now derived, so anything but « ignorer » imports.
        mode: row.mode === "skip" ? "skip" : "import",
        values: row.values ?? {},
      })),
    );
    setFileName(draft.file_name);
    setMappedColumns(draft.payload.mapped_columns ?? {});
    setIgnoredColumns(draft.payload.ignored_columns ?? []);
    draftAutosave.markUnsaved();
    setResumePrompt(null);
    setInitialized(true);
  }

  const restartMutation = useMutation({
    mutationFn: () => {
      // Drop the debounced save first: firing after the DELETE, it would recreate the
      // very draft we are deleting.
      draftAutosave.cancel();
      return membersApi.deleteImportDraft();
    },
    onSuccess: () => {
      setRows([]);
      setFileName(null);
      setMappedColumns({});
      setIgnoredColumns([]);
      draftAutosave.markUnsaved();
      setResumePrompt(null);
      setInitialized(true);
    },
  });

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
  const rowsJson = JSON.stringify(rows);

  // The response is kept together with the rows it describes: once a cell is edited, the
  // previous verdict is stale and must stop driving the UI until the next validation lands —
  // « met à jour Camille Durand », answered for an address since edited, would be a lie.
  const [validation, setValidation] = useState<{
    plan: MemberImportPreviewResponse;
    rowsJson: string;
  } | null>(null);

  const validateMutation = useMutation({
    mutationFn: (plan: MemberImportPlanRequest) => membersApi.validateImport(plan),
    onSuccess: (data, variables) =>
      setValidation({ plan: data, rowsJson: JSON.stringify(variables.rows) }),
  });

  useEffect(() => {
    if (!initialized || rows.length === 0) return;
    const timer = window.setTimeout(() => validateMutation.mutate({ rows }), 700);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsJson, initialized]);

  const isStale = validation === null || validation.rowsJson !== rowsJson;

  const serverRows = useMemo(() => {
    const map = new Map<string, MemberImportRowOut>();
    for (const row of validation?.plan.rows ?? []) map.set(row.key, row);
    return map;
  }, [validation]);

  function serverRow(key: string): MemberImportRowOut | undefined {
    return isStale ? undefined : serverRows.get(key);
  }

  function rowState(row: MemberImportRowIn): RowState {
    if (row.mode === "skip") return "skipped";
    if (Object.keys(clientErrors.get(row.key) ?? {}).length > 0) return "invalid";
    if (duplicates.has(row.key)) return "duplicate";

    const server = serverRow(row.key);
    if (!server) return "ready";
    if (Object.keys(server.field_errors).length > 0 || server.errors.length > 0) return "invalid";
    // The server matched the e-mail against the database: it, not the admin, decides.
    return server.existing ? "update" : "ready";
  }

  const states = useMemo(() => {
    const map = new Map<string, RowState>();
    for (const row of rows) map.set(row.key, rowState(row));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, clientErrors, duplicates, serverRows, isStale]);

  const counts = useMemo(() => {
    const tally = { ready: 0, update: 0, duplicate: 0, invalid: 0, skipped: 0 };
    for (const state of states.values()) tally[state] += 1;
    return tally;
  }, [states]);

  const blocking = counts.duplicate + counts.invalid;
  const importable = counts.ready + counts.update;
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

  const [plan, setPlan] = useState<MemberImportPreviewResponse | null>(null);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [committed, setCommitted] = useState<MemberImportCommitResponse | null>(null);

  // The « Enregistrer » button revalidates against the live database, then shows the recap:
  // what is confirmed is exactly the plan the commit will re-run.
  const previewMutation = useMutation({
    mutationFn: (request: MemberImportPlanRequest) => membersApi.validateImport(request),
    onSuccess: (data, variables) => {
      setValidation({ plan: data, rowsJson: JSON.stringify(variables.rows) });
      setPlan(data);
    },
  });

  const commitMutation = useMutation({
    mutationFn: async (request: MemberImportPlanRequest) => {
      // Save the draft first: the commit flags the *stored* draft as completed, so a stale
      // one would be the version offered on a later "reprendre".
      await draftAutosave.flush();
      return membersApi.commitImport(request);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["members"] });
      queryClient.invalidateQueries({ queryKey: ["member-import-draft"] });
      draftAutosave.markSaved(); // committed: nothing left to autosave
      setCommitted(data);
      setPlan(null);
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

  // Leaving the utility waits for the draft to be on the server: the last edits may still be
  // sitting in the debounce window, and losing them silently is the one thing the stored
  // draft exists to prevent. On failure the dialog stays open with the error.
  const quitMutation = useMutation({
    mutationFn: () => draftAutosave.flush(),
    onSuccess: () => navigate("/members"),
  });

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
            <span className="text-muted">
              {validateMutation.isPending || isStale ? "Vérification…" : null}
            </span>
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
                    server={serverRow(row.key)}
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

      {resumePrompt ? (
        <ResumeDraftDialog
          draft={resumePrompt}
          busy={restartMutation.isPending}
          error={restartMutation.error}
          onResume={() => resumeDraft(resumePrompt)}
          onRestart={() => restartMutation.mutate()}
          onQuit={() => navigate("/members")}
        />
      ) : null}

      {plan ? (
        <MemberImportSummaryDialog
          plan={plan}
          fields={fields}
          busy={commitMutation.isPending}
          error={commitMutation.error}
          onConfirm={() => commitMutation.mutate(planRequest)}
          onCancel={() => {
            setPlan(null);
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
          busy={quitMutation.isPending}
          error={quitMutation.error}
          onConfirm={() => quitMutation.mutate()}
          onCancel={() => {
            setConfirmQuit(false);
            quitMutation.reset();
          }}
        />
      ) : null}

      {confirmCancel ? (
        <ConfirmDialog
          title="Annuler l'import"
          confirmLabel="Annuler l'import"
          message="Le brouillon sera définitivement supprimé et aucun membre ne sera créé. Les membres déjà enregistrés ne sont pas affectés."
          busy={restartMutation.isPending}
          error={restartMutation.error}
          onConfirm={() =>
            restartMutation.mutate(undefined, { onSuccess: () => navigate("/members") })
          }
          onCancel={() => setConfirmCancel(false)}
        />
      ) : null}
    </div>
  );
}

const BADGE_VARIANT: Record<RowState, "success" | "primary" | "warning" | "danger" | "neutral"> = {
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
