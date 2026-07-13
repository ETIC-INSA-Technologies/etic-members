import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { membersApi } from "../../../api/members";
import { useMemberImportDraft, useMemberImportSchema } from "../../../hooks/useMemberImport";
import { useColumnPrefs } from "../../../hooks/useColumnPrefs";
import { useAuth } from "../../../auth/AuthContext";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { ColumnPicker } from "../../../components/ColumnPicker";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { DownloadIcon, FileIcon, UploadIcon } from "../../../components/Icons";
import { Modal } from "../../../components/Modal";
import { PageHeader } from "../../../components/PageHeader";
import { QueryBoundary } from "../../../components/QueryBoundary";
import { RequiredMark } from "../../../components/RequiredMark";
import { SegmentedControl } from "../../../components/SegmentedControl";
import type { SegmentedOption } from "../../../components/SegmentedControl";
import { NO_AUTOFILL } from "../../../utils/noAutofill";
import { mapColumns, parseCsv, rowValues, toCsv } from "./csv";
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

/** Visual state of a line, also used by the « état » filter and by the counters. */
type RowState = "ready" | "update" | "conflict" | "duplicate" | "invalid" | "skipped";

/** Spelled out in the « état » filter, where there is room and the wording must be unambiguous. */
const STATE_LABEL: Record<RowState, string> = {
  ready: "Prêt à importer",
  update: "Mise à jour d'un membre existant",
  conflict: "Conflit avec un membre existant",
  duplicate: "Doublon dans le fichier",
  invalid: "Ligne invalide",
  skipped: "Ligne ignorée",
};

/**
 * One word per state for the in-table badge: the column is pinned, so its width is paid for on
 * every screen — sizing it for « Conflit avec un membre existant » would waste half the pinned
 * area on the line that says « Prêt ». The full wording stays one hover away (the badge's title)
 * and in the filter, and the row's colour carries the meaning anyway.
 */
const STATE_BADGE_LABEL: Record<RowState, string> = {
  ready: "Prêt",
  update: "Mise à jour",
  conflict: "Conflit",
  duplicate: "Doublon",
  invalid: "Invalide",
  skipped: "Ignorée",
};

const MODE_OPTIONS: SegmentedOption<Exclude<MemberImportMode, "skip">>[] = [
  { value: "create", label: "Créer", activeClass: "is-create", title: "Créer un nouveau membre" },
  {
    value: "update",
    label: "Mettre à jour",
    activeClass: "is-update",
    title: "Compléter la fiche du membre existant avec les valeurs du fichier",
  },
];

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

  const lastSavedRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  function resumeDraft(draft: MemberImportDraft) {
    setRows(
      (draft.payload.rows ?? []).map((row) => ({
        key: row.key || nextRowKey(),
        mode: row.mode ?? "create",
        values: row.values ?? {},
      })),
    );
    setFileName(draft.file_name);
    setMappedColumns(draft.payload.mapped_columns ?? {});
    setIgnoredColumns(draft.payload.ignored_columns ?? []);
    lastSavedRef.current = null;
    setResumePrompt(null);
    setInitialized(true);
  }

  const restartMutation = useMutation({
    mutationFn: () => {
      // Drop the debounced save first: firing after the DELETE, it would recreate the
      // very draft we are deleting.
      cancelPendingSave();
      return membersApi.deleteImportDraft();
    },
    onSuccess: () => {
      setRows([]);
      setFileName(null);
      setMappedColumns({});
      setIgnoredColumns([]);
      lastSavedRef.current = null;
      setResumePrompt(null);
      setInitialized(true);
    },
  });

  // --- Draft autosave (debounced) --------------------------------------------------------
  // The draft is saved in the background as the table is corrected. There is no status
  // indicator: the actions that end the import (quitter, enregistrer) wait for the save to
  // land instead, so the user never has to watch it.

  const hasRows = rows.length > 0;
  const payloadJson = JSON.stringify(
    initialized && hasRows
      ? ({
          rows,
          mapped_columns: mappedColumns,
          ignored_columns: ignoredColumns,
        } satisfies MemberImportDraftPayload)
      : null,
  );

  function cancelPendingSave() {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }

  /** Save the draft now if the last edits are not on the server yet; awaits the write. */
  async function flushDraft(): Promise<void> {
    if (!initialized || !hasRows) return;
    if (payloadJson === lastSavedRef.current) return;
    cancelPendingSave();
    await membersApi.saveImportDraft(fileName, JSON.parse(payloadJson) as MemberImportDraftPayload);
    lastSavedRef.current = payloadJson;
  }

  useEffect(() => {
    // An empty table is not a draft worth storing: nothing to save before a file is read.
    if (!initialized || !hasRows) return;
    if (payloadJson === lastSavedRef.current) return;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      membersApi
        .saveImportDraft(fileName, JSON.parse(payloadJson) as MemberImportDraftPayload)
        .then(() => {
          lastSavedRef.current = payloadJson;
        })
        // A failed autosave is not surfaced: the retry happens on the next edit, and the
        // actions that leave the page save again and do report an error.
        .catch(() => undefined);
    }, 1200);
    return cancelPendingSave;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadJson, initialized]);

  // A tab close / hard reload with a save still in flight would lose the last edits.
  useEffect(() => {
    function beforeUnload(e: BeforeUnloadEvent) {
      if (initialized && hasRows && payloadJson !== lastSavedRef.current) e.preventDefault();
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [initialized, payloadJson, hasRows]);

  // --- Column preferences (show/hide, like the members list) ------------------------------
  // The e-mail is the key of every line: it is always shown and never offered in the picker.
  const optionalKeys = useMemo(() => fields.filter((f) => f.key !== "email").map((f) => f.key), [fields]);
  const { prefs, toggle, reorder } = useColumnPrefs("member-import-columns", optionalKeys, [
    "first_name",
    "last_name",
    "phone",
  ]);
  const visibleFields = prefs.order
    .filter((key) => prefs.visible.includes(key))
    .map((key) => fieldByKey.get(key))
    .filter((f): f is MemberImportFieldSpec => f !== undefined);

  // --- Reading the file --------------------------------------------------------------------

  async function handleFile(file: File) {
    setFileError(null);
    let table: string[][];
    try {
      table = parseCsv(await file.text());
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
        mode: "create" as const,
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

  function setValue(key: string, field: string, value: string) {
    setRows((prev) =>
      prev.map((row) => {
        if (row.key !== key) return row;
        const next = { ...row, values: { ...row.values, [field]: value || null } };
        // Changing the e-mail changes *who* the row is: a « mise à jour » decided against
        // the previous address must not carry over to another member.
        if (field === "email" && row.mode === "update") next.mode = "create";
        return next;
      }),
    );
  }

  function setMode(key: string, mode: MemberImportMode) {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, mode } : row)));
  }

  function removeRow(key: string) {
    setRows((prev) => prev.filter((row) => row.key !== key));
  }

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

  const planRequest: MemberImportPlanRequest = useMemo(() => ({ rows }), [rows]);
  const rowsJson = JSON.stringify(rows);

  // The response is kept together with the rows it describes: once a cell is edited, the
  // previous verdict (and the conflict it reported) is stale and must stop driving the UI
  // until the next validation lands — a conflict answered for another e-mail is a lie.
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
    if (server) {
      if (Object.keys(server.field_errors).length > 0) return "invalid";
      if (server.errors.length > 0) {
        // An existing member + « Créer » is the conflict the admin has to arbitrate; every
        // other server error is a plain invalid line.
        return server.existing && row.mode === "create" ? "conflict" : "invalid";
      }
    }
    if (row.mode === "update") return "update";
    return "ready";
  }

  const states = useMemo(() => {
    const map = new Map<string, RowState>();
    for (const row of rows) map.set(row.key, rowState(row));
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, clientErrors, duplicates, serverRows, isStale]);

  const counts = useMemo(() => {
    const tally = { ready: 0, update: 0, conflict: 0, duplicate: 0, invalid: 0, skipped: 0 };
    for (const state of states.values()) tally[state] += 1;
    return tally;
  }, [states]);

  const blocking = counts.conflict + counts.duplicate + counts.invalid;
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
      await flushDraft();
      return membersApi.commitImport(request);
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["members"] });
      queryClient.invalidateQueries({ queryKey: ["member-import-draft"] });
      lastSavedRef.current = payloadJson; // committed: nothing left to autosave
      setCommitted(data);
      setPlan(null);
    },
  });

  function openSummary() {
    if (!readyToSave) {
      setValidationMessage(
        blocking > 0
          ? `${blocking} ligne(s) bloquent l'import (invalides, doublons ou conflits) : corrigez-les, ignorez-les ou supprimez-les.`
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
    mutationFn: () => flushDraft(),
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
              <Badge variant={blocking === 0 ? "success" : "warning"}>
                {importable} valide(s)
              </Badge>{" "}
              {blocking > 0 ? <Badge variant="danger">{blocking} à corriger</Badge> : null}{" "}
              {counts.skipped > 0 ? <Badge variant="neutral">{counts.skipped} ignorée(s)</Badge> : null}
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
                  {/* État + e-mail stay pinned while the other columns scroll: with a wide
                      file, a cell in view must always say whose line it is and how it fares. */}
                  <th className="import-sticky import-col-state">État</th>
                  <th className="import-sticky import-col-email">
                    E-mail
                    <RequiredMark />
                  </th>
                  {visibleFields.map((field) => (
                    <th key={field.key} title={field.help ?? undefined}>
                      {field.label}
                      {field.required ? <RequiredMark /> : null}
                    </th>
                  ))}
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => {
                  const state = states.get(row.key) ?? "ready";
                  const server = serverRow(row.key);
                  const errors = {
                    ...(clientErrors.get(row.key) ?? {}),
                    ...(server?.field_errors ?? {}),
                  };
                  return (
                    <tr key={row.key} className={`import-row-${state}`}>
                      <td className="import-sticky import-col-state">
                        <Badge variant={BADGE_VARIANT[state]} title={STATE_LABEL[state]}>
                          {STATE_BADGE_LABEL[state]}
                        </Badge>
                        {server?.existing ? (
                          <p className="import-row-messages">
                            Membre existant :{" "}
                            <Link to={`/members/${server.existing.id}`}>
                              {server.existing.label}
                            </Link>
                          </p>
                        ) : null}
                        {row.mode !== "skip" && duplicates.has(row.key) ? (
                          <p className="import-row-messages">
                            Cette adresse apparaît sur une autre ligne du fichier.
                          </p>
                        ) : null}
                        {server?.errors.map((error) => (
                          <p key={error} className="import-cell-error">
                            {error}
                          </p>
                        ))}
                      </td>

                      <td
                        className={`import-sticky import-col-email${errors.email ? " is-invalid" : ""}`}
                      >
                        <input
                          type="search"
                          inputMode="email"
                          aria-label="E-mail"
                          value={row.values.email ?? ""}
                          onChange={(e) => setValue(row.key, "email", e.target.value)}
                          disabled={row.mode === "skip"}
                          {...NO_AUTOFILL}
                        />
                        {errors.email ? <p className="import-cell-error">{errors.email}</p> : null}
                      </td>

                      {visibleFields.map((field) => (
                        <td
                          key={field.key}
                          className={errors[field.key] ? "is-invalid" : undefined}
                        >
                          <CellInput
                            field={field}
                            value={row.values[field.key] ?? ""}
                            disabled={row.mode === "skip"}
                            onChange={(value) => setValue(row.key, field.key, value)}
                          />
                          {errors[field.key] ? (
                            <p className="import-cell-error">{errors[field.key]}</p>
                          ) : null}
                          {server?.conflicts
                            .filter((conflict) => conflict.field === field.key)
                            .map((conflict) => (
                              <p key={conflict.field} className="import-row-messages">
                                Actuellement : {conflict.current ?? "vide"}
                              </p>
                            ))}
                        </td>
                      ))}

                      <td>
                        <div className="import-actions">
                          {server?.existing && row.mode !== "skip" ? (
                            <SegmentedControl
                              ariaLabel="Créer ou mettre à jour"
                              value={row.mode as Exclude<MemberImportMode, "skip">}
                              options={MODE_OPTIONS}
                              onChange={(mode) => setMode(row.key, mode)}
                            />
                          ) : null}
                          <Button
                            size="sm"
                            onClick={() => setMode(row.key, row.mode === "skip" ? "create" : "skip")}
                            title={
                              row.mode === "skip"
                                ? "Réintégrer la ligne dans l'import"
                                : "Exclure la ligne de l'import (elle reste affichée)"
                            }
                          >
                            {row.mode === "skip" ? "Réintégrer" : "Ignorer"}
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => removeRow(row.key)}
                            title="Retirer la ligne du tableau"
                          >
                            Supprimer
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}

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
  conflict: "warning",
  duplicate: "warning",
  invalid: "danger",
  skipped: "neutral",
};

// --- Sub-components ------------------------------------------------------------------------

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
  const completed = draft.completed_at !== null;
  const rowCount = draft.payload.rows?.length ?? 0;
  return (
    <Modal
      title="Import en cours"
      onClose={onQuit}
      footer={
        <>
          <Button onClick={onQuit} disabled={busy}>
            Quitter
          </Button>
          <Button variant="danger" onClick={onRestart} disabled={busy}>
            {busy ? "…" : "Repartir de zéro"}
          </Button>
          <Button variant="primary" onClick={onResume} disabled={busy}>
            Reprendre au même point
          </Button>
        </>
      }
    >
      {error ? <div className="alert alert-error">Échec de la suppression du brouillon.</div> : null}
      <p>
        {completed
          ? `Un import${draft.file_name ? ` (« ${draft.file_name} »)` : ""} a déjà été mené à son terme et enregistré `
          : `Un import${draft.file_name ? ` du fichier « ${draft.file_name} »` : ""} est en cours (${rowCount} ligne(s)) `}
        (dernière modification le{" "}
        {new Date(draft.updated_at).toLocaleString("fr-FR", {
          dateStyle: "long",
          timeStyle: "short",
        })}
        ).
      </p>
      <p>
        Vous pouvez reprendre le tableau au même point, ou repartir de zéro (le brouillon sera
        supprimé — les membres déjà enregistrés ne sont pas affectés).
      </p>
    </Modal>
  );
}
