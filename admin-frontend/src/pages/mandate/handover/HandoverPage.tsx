import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { mandateApi } from "../../../api/mandate";
import { useHandoverContext, useHandoverDraft } from "../../../hooks/useMandate";
import { usePoles } from "../../../hooks/usePoles";
import { usePositions } from "../../../hooks/usePositions";
import { useAuth } from "../../../auth/AuthContext";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { ColumnPicker } from "../../../components/ColumnPicker";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { Modal } from "../../../components/Modal";
import { MemberSearchSelect } from "../../../components/MemberSearchSelect";
import { PositionSearchSelect } from "../../../components/PositionSearchSelect";
import { PageHeader } from "../../../components/PageHeader";
import { QueryBoundary } from "../../../components/QueryBoundary";
import { SegmentedControl } from "../../../components/SegmentedControl";
import type { SegmentedOption } from "../../../components/SegmentedControl";
import { BoardBadge, StatusBadge } from "../../../components/StatusBadge";
import { useColumnPrefs } from "../../../hooks/useColumnPrefs";
import { HandoverSummaryDialog } from "./HandoverSummaryDialog";
import type {
  HandoverContextResponse,
  HandoverDecisionKind,
  HandoverDraft,
  HandoverDraftPayload,
  HandoverPlanRequest,
  HandoverPreviewResponse,
  HandoverRow,
  Member,
  MemberStatus,
} from "../../../types/api";

// --- Local state shapes ----------------------------------------------------------

/** Per-current-mandate working state; `decision === null` means "not treated yet". */
interface RowDecision {
  decision: HandoverDecisionKind | null;
  position_id: string | null;
  planned_status: MemberStatus | null;
}

/** A future mandate for a member without a current one ("Ajouter un futur mandat"). */
interface AdditionRow {
  key: string;
  member_id: string | null;
  member_label: string | null;
  position_id: string | null;
  planned_status: MemberStatus;
}

const EMPTY_DECISION: RowDecision = { decision: null, position_id: null, planned_status: null };

const STATUS_OPTIONS: { value: MemberStatus; label: string }[] = [
  { value: "active", label: "Actif" },
  { value: "alumni", label: "Alumni" },
  { value: "disabled", label: "Désactivé" },
];

// The active segment takes the colour of the row state it produces (conservé = vert,
// départ = orange…), so the button and its line always read as the same decision.
const DECISION_OPTIONS: SegmentedOption<HandoverDecisionKind>[] = [
  { value: "keep", label: "Conserver", activeClass: "is-keep" },
  { value: "change", label: "Changer", activeClass: "is-change" },
  { value: "leave", label: "Départ", activeClass: "is-leave" },
];

/** Visual state of a line, also used by the « statut » filter. */
type RowState = "untreated" | "keep" | "change" | "leave" | "new" | "invalid";

const STATE_LABEL: Record<RowState, string> = {
  untreated: "Non traité",
  keep: "Poste conservé",
  change: "Poste modifié",
  leave: "Départ",
  new: "Nouveau mandat",
  invalid: "Ligne invalide",
};

function rowLabel(row: HandoverRow): string {
  const full = [row.first_name, row.last_name].filter(Boolean).join(" ").trim();
  return full || row.email;
}

function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

let additionSeq = 0;
function nextAdditionKey(): string {
  additionSeq += 1;
  return `add-${Date.now()}-${additionSeq}`;
}

// --- Page ------------------------------------------------------------------------

export function HandoverPage() {
  const { hasPermission } = useAuth();
  const allowed =
    hasPermission("eticmembers.org.manage") && hasPermission("eticmembers.members.manage");
  if (!allowed) {
    return (
      <div className="page">
        <div className="alert alert-info">
          Vous n'avez pas les permissions nécessaires (eticmembers.org.manage et
          eticmembers.members.manage) pour accéder à l'utilitaire de passation.
        </div>
      </div>
    );
  }
  return <HandoverPageContent />;
}

function HandoverPageContent() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const contextQuery = useHandoverContext();
  const draftQuery = useHandoverDraft();
  const polesQuery = usePoles();
  const positionsQuery = usePositions();

  const ctx = contextQuery.data ?? null;

  const positionById = useMemo(
    () => new Map((positionsQuery.data?.items ?? []).map((p) => [p.id, p])),
    [positionsQuery.data],
  );
  const poleNameByCode = useMemo(
    () => new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name])),
    [polesQuery.data],
  );
  const poleLabel = (code: string | null | undefined) =>
    code ? (poleNameByCode.get(code) ?? code) : "—";
  const boardIds = useMemo(() => new Set(ctx?.board_member_ids ?? []), [ctx]);
  const existingNextByMember = useMemo(
    () => new Map((ctx?.existing_next ?? []).map((m) => [m.member_id, m])),
    [ctx],
  );

  // --- Working state ---------------------------------------------------------------
  const [initialized, setInitialized] = useState(false);
  const [resumePrompt, setResumePrompt] = useState<HandoverDraft | null>(null);
  const [decisions, setDecisions] = useState<Record<string, RowDecision>>({});
  const [additions, setAdditions] = useState<AdditionRow[]>([]);

  // Default planned status: stay -> actif; leave -> alumni for anyone who ever held a
  // board (CA) position, désactivé otherwise (cahier de la passation, §6).
  function defaultStatusFor(kind: HandoverDecisionKind, memberId: string): MemberStatus {
    if (kind === "leave") return boardIds.has(memberId) ? "alumni" : "disabled";
    return "active";
  }

  // --- Draft <-> state -------------------------------------------------------------

  function buildDraftPayload(): HandoverDraftPayload {
    return { decisions, additions };
  }

  function applyDraftPayload(payload: HandoverDraftPayload, context: HandoverContextResponse) {
    const known = new Set(context.rows.map((r) => r.mandate_id));
    const cleaned: Record<string, RowDecision> = {};
    for (const [mandateId, value] of Object.entries(payload.decisions ?? {})) {
      if (!known.has(mandateId)) continue; // mandate deleted since the draft was saved
      cleaned[mandateId] = {
        decision: value.decision ?? null,
        position_id: value.position_id ?? null,
        planned_status: value.planned_status ?? null,
      };
    }
    setDecisions(cleaned);
    setAdditions(
      (payload.additions ?? []).map((a) => ({
        key: a.key || nextAdditionKey(),
        member_id: a.member_id ?? null,
        member_label: a.member_label ?? null,
        position_id: a.position_id ?? null,
        planned_status: a.planned_status ?? "active",
      })),
    );
  }

  // --- Initialisation: fresh start or resume the stored draft -----------------------
  useEffect(() => {
    if (initialized || !ctx || draftQuery.data === undefined) return;
    const draft = draftQuery.data.draft;
    if (draft) {
      setResumePrompt(draft);
    } else {
      setInitialized(true);
    }
  }, [initialized, ctx, draftQuery.data]);

  const lastSavedRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  function resumeDraft(draft: HandoverDraft) {
    if (ctx) applyDraftPayload(draft.payload, ctx);
    // What we just loaded is exactly what the server holds: no autosave needed yet. The
    // payload passes through JSON to match buildDraftPayload's serialization.
    lastSavedRef.current = null;
    setResumePrompt(null);
    setInitialized(true);
  }

  const restartMutation = useMutation({
    mutationFn: () => {
      // Drop the debounced save first: firing after the DELETE, it would recreate the
      // very draft we are deleting.
      cancelPendingSave();
      return mandateApi.deleteHandoverDraft();
    },
    onSuccess: () => {
      setDecisions({});
      setAdditions([]);
      lastSavedRef.current = null;
      setResumePrompt(null);
      setInitialized(true);
    },
  });

  // --- Draft autosave (debounced) ----------------------------------------------------
  // The draft is saved in the background as the table is filled in. There is no status
  // indicator: the actions that end the preparation (quitter, enregistrer) wait for the
  // save to land instead, so the user never has to watch it.

  const payloadJson = JSON.stringify(initialized ? buildDraftPayload() : null);

  function cancelPendingSave() {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }

  /** Save the draft now if the last edits are not on the server yet; awaits the write. */
  async function flushDraft(): Promise<void> {
    if (!initialized || !ctx) return;
    if (payloadJson === lastSavedRef.current) return;
    cancelPendingSave();
    const payload = JSON.parse(payloadJson) as HandoverDraftPayload;
    await mandateApi.saveHandoverDraft(ctx.next_year, payload);
    lastSavedRef.current = payloadJson;
  }

  useEffect(() => {
    if (!initialized || !ctx) return;
    if (payloadJson === lastSavedRef.current) return;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const payload = JSON.parse(payloadJson) as HandoverDraftPayload;
      mandateApi
        .saveHandoverDraft(ctx.next_year, payload)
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
      if (initialized && payloadJson !== lastSavedRef.current) e.preventDefault();
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [initialized, payloadJson]);

  // --- Row mutations -----------------------------------------------------------------

  function setDecision(mandateId: string, memberId: string, kind: HandoverDecisionKind) {
    setDecisions((prev) => {
      const current = prev[mandateId] ?? EMPTY_DECISION;
      return {
        ...prev,
        [mandateId]: {
          decision: kind,
          // Switching away from "change" drops the picked position; the planned status
          // is (re)prefilled from the decision, then stays freely editable.
          position_id: kind === "change" ? current.position_id : null,
          planned_status: defaultStatusFor(kind, memberId),
        },
      };
    });
  }

  function setRowPosition(mandateId: string, positionId: string) {
    setDecisions((prev) => ({
      ...prev,
      [mandateId]: { ...(prev[mandateId] ?? EMPTY_DECISION), position_id: positionId || null },
    }));
  }

  function setRowStatus(mandateId: string, status: MemberStatus) {
    setDecisions((prev) => ({
      ...prev,
      [mandateId]: { ...(prev[mandateId] ?? EMPTY_DECISION), planned_status: status },
    }));
  }

  function patchAddition(key: string, patch: Partial<AdditionRow>) {
    setAdditions((prev) => prev.map((a) => (a.key === key ? { ...a, ...patch } : a)));
  }

  // --- Derived row states ---------------------------------------------------------------

  const memberIdUses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of ctx?.rows ?? []) counts.set(row.member_id, 1);
    for (const a of additions) {
      if (a.member_id) counts.set(a.member_id, (counts.get(a.member_id) ?? 0) + 1);
    }
    return counts;
  }, [ctx, additions]);

  function rowState(row: HandoverRow): RowState {
    const d = decisions[row.mandate_id];
    if (!d?.decision) return "untreated";
    if (d.decision === "change" && !d.position_id) return "invalid";
    if (d.decision === "leave" && existingNextByMember.has(row.member_id)) return "invalid";
    return d.decision;
  }

  function additionState(addition: AdditionRow): RowState {
    if (addition.member_id && (memberIdUses.get(addition.member_id) ?? 0) > 1) return "invalid";
    if (!addition.member_id || !addition.position_id) return "untreated";
    return "new";
  }

  // --- Filters ---------------------------------------------------------------------------

  const [search, setSearch] = useState("");
  const [poleFilter, setPoleFilter] = useState("");
  const [stateFilter, setStateFilter] = useState<"" | RowState>("");

  const visibleRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (ctx?.rows ?? []).filter((row) => {
      if (needle && !`${rowLabel(row)} ${row.email}`.toLowerCase().includes(needle)) return false;
      if (poleFilter && row.pole !== poleFilter) return false;
      if (stateFilter && rowState(row) !== stateFilter) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, search, poleFilter, stateFilter, decisions, existingNextByMember]);

  const visibleAdditions = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return additions.filter((a) => {
      // An unfinished line always stays visible: hiding what you are editing is worse
      // than a filter mismatch.
      if (!a.member_id || !a.position_id) return true;
      if (needle && !(a.member_label ?? "").toLowerCase().includes(needle)) return false;
      const position = a.position_id ? positionById.get(a.position_id) : undefined;
      if (poleFilter && position?.pole !== poleFilter) return false;
      if (stateFilter && additionState(a) !== stateFilter) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [additions, search, poleFilter, stateFilter, memberIdUses, positionById]);

  // --- Optional columns (show/hide, like the members list) --------------------------------
  // All but `future_pole` describe the current mandate and are rendered, in the picker's
  // order, on the left side of the table; `future_pole` belongs to the future mandate and
  // keeps its fixed place there — the picker only decides whether it shows at all.
  const COLUMN_LABELS: Record<string, string> = {
    position: "Poste actuel",
    pole: "Pôle actuel",
    member_status: "Statut actuel",
    email: "E-mail",
    category: "CA",
    future_pole: "Futur pôle",
  };
  // Storage key versioned: the previous release had "Poste actuel" as a fixed column, so a
  // stored preference from it lists neither the key nor its visibility — reusing the key
  // would leave the column hidden for anyone who already opened the utility.
  const { prefs, toggle, reorder } = useColumnPrefs(
    "handover-columns-v2",
    ["position", "pole", "member_status", "email", "category", "future_pole"],
    ["position", "member_status"],
  );
  const refColumns = prefs.order.filter(
    (k) => k !== "future_pole" && prefs.visible.includes(k),
  );
  const showFuturePole = prefs.visible.includes("future_pole");

  function refCell(row: HandoverRow | null, key: string) {
    // `row === null` on an added line: it has no current mandate, so every reference cell
    // is empty — except the position, which says so.
    if (row === null) {
      return (
        <td key={key} className="text-muted">
          {key === "position" ? "Aucun mandat" : "—"}
        </td>
      );
    }
    switch (key) {
      case "position":
        return <td key={key}>{row.position}</td>;
      case "pole":
        return <td key={key}>{poleLabel(row.pole)}</td>;
      case "member_status":
        return (
          <td key={key}>
            <StatusBadge status={row.member_status} />
          </td>
        );
      case "email":
        return <td key={key}>{row.email}</td>;
      case "category":
        return (
          <td key={key}>
            <BoardBadge isBoard={row.is_board} />
          </td>
        );
      default:
        return <td key={key} />;
    }
  }

  // --- Counters & validation --------------------------------------------------------------

  const totalCount = (ctx?.rows.length ?? 0) + additions.length;
  const treatedCount =
    (ctx?.rows ?? []).filter((r) => decisions[r.mandate_id]?.decision).length +
    additions.filter((a) => a.member_id && a.position_id).length;
  const invalidCount =
    (ctx?.rows ?? []).filter((r) => rowState(r) === "invalid").length +
    additions.filter((a) => additionState(a) === "invalid").length;

  const allTreated = ctx
    ? ctx.rows.every((r) => decisions[r.mandate_id]?.decision) &&
      additions.every((a) => a.member_id && a.position_id)
    : false;
  const readyToSave = allTreated && invalidCount === 0 && totalCount >= 0;

  // --- Preview / commit -------------------------------------------------------------------

  const [plan, setPlan] = useState<HandoverPreviewResponse | null>(null);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [committed, setCommitted] = useState<HandoverPreviewResponse | null>(null);

  function buildPlanRequest(): HandoverPlanRequest {
    return {
      target_year: ctx?.next_year ?? "",
      decisions: (ctx?.rows ?? [])
        .filter((r) => decisions[r.mandate_id]?.decision)
        .map((r) => {
          const d = decisions[r.mandate_id];
          return {
            mandate_id: r.mandate_id,
            decision: d.decision as HandoverDecisionKind,
            position_id: d.decision === "change" ? d.position_id : null,
            planned_status: d.planned_status ?? "active",
          };
        }),
      additions: additions
        .filter((a) => a.member_id && a.position_id)
        .map((a) => ({
          member_id: a.member_id as string,
          position_id: a.position_id as string,
          planned_status: a.planned_status,
        })),
    };
  }

  const previewMutation = useMutation({
    mutationFn: (request: HandoverPlanRequest) => mandateApi.previewHandover(request),
    onSuccess: (data) => setPlan(data),
  });

  const commitMutation = useMutation({
    mutationFn: async (request: HandoverPlanRequest) => {
      // Save the draft first: the commit flags the *stored* draft as completed, so a
      // stale one would be the version offered on a later "reprendre".
      await flushDraft();
      return mandateApi.commitHandover(request);
    },
    onSuccess: () => {
      // Everything the handover touched: mandates, member statuses, the draft flag.
      queryClient.invalidateQueries({ queryKey: ["mandates"] });
      queryClient.invalidateQueries({ queryKey: ["mandate-years"] });
      queryClient.invalidateQueries({ queryKey: ["current-officers"] });
      queryClient.invalidateQueries({ queryKey: ["members"] });
      queryClient.invalidateQueries({ queryKey: ["handover-context"] });
      queryClient.invalidateQueries({ queryKey: ["handover-draft"] });
      lastSavedRef.current = payloadJson; // committed: nothing left to autosave
      setCommitted(plan);
      setPlan(null);
    },
  });

  function openSummary() {
    if (!readyToSave) {
      const untreated = totalCount - treatedCount;
      setValidationMessage(
        [
          untreated > 0 ? `${untreated} ligne(s) non traitée(s)` : null,
          invalidCount > 0 ? `${invalidCount} ligne(s) invalide(s)` : null,
        ]
          .filter(Boolean)
          .join(" et ") + " : chaque personne doit être marquée avant l'enregistrement.",
      );
      return;
    }
    setValidationMessage(null);
    previewMutation.mutate(buildPlanRequest());
  }

  // Leaving the utility waits for the draft to be on the server: the last edits may still
  // be sitting in the debounce window, and losing them silently is the one thing the
  // stored draft exists to prevent. On failure the dialog stays open with the error.
  const quitMutation = useMutation({
    mutationFn: () => flushDraft(),
    onSuccess: () => navigate("/mandate"),
  });

  return (
    <div className="page">
      <PageHeader
        title="Utilitaire de passation"
        subtitle={
          ctx
            ? `Mandat actuel ${ctx.current_year} → préparation du mandat ${ctx.next_year}. ` +
              `Les statuts prévus seront appliqués le ${formatDate(ctx.apply_on)}.`
            : "Préparation des mandats de l'année suivante."
        }
        actions={
          <>
            <Button onClick={() => setConfirmQuit(true)}>Quitter</Button>
            <Button variant="danger" onClick={() => setConfirmCancel(true)}>
              Annuler
            </Button>
            <Button
              variant="primary"
              onClick={openSummary}
              disabled={previewMutation.isPending || !initialized}
            >
              {previewMutation.isPending ? "Validation…" : "Enregistrer"}
            </Button>
          </>
        }
      />

      <QueryBoundary query={contextQuery}>
        {(context) => (
          <div className="card">
            <div className="card-header">
              <h2>
                Futurs mandats {context.next_year}{" "}
                <Badge variant={treatedCount === totalCount ? "success" : "warning"}>
                  {treatedCount} / {totalCount} traitées
                </Badge>{" "}
                {invalidCount > 0 ? (
                  <Badge variant="danger">{invalidCount} invalide(s)</Badge>
                ) : null}
              </h2>
              <Button
                onClick={() =>
                  setAdditions((prev) => [
                    // Prepended, not appended: the new line appears at the top of the table,
                    // in sight, instead of below several dozen rows.
                    {
                      key: nextAdditionKey(),
                      member_id: null,
                      member_label: null,
                      position_id: null,
                      planned_status: "active",
                    },
                    ...prev,
                  ])
                }
              >
                + Ajouter un futur mandat
              </Button>
            </div>

            {validationMessage ? (
              <div className="card-controls">
                <div className="alert alert-error">{validationMessage}</div>
              </div>
            ) : null}

            <div className="card-controls handover-controls">
              <input
                type="search"
                placeholder="Rechercher par nom…"
                aria-label="Rechercher par nom"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                aria-label="Filtrer par pôle"
                value={poleFilter}
                onChange={(e) => setPoleFilter(e.target.value)}
              >
                <option value="">Tous les pôles</option>
                {(polesQuery.data?.items ?? []).map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filtrer par état"
                value={stateFilter}
                onChange={(e) => setStateFilter(e.target.value as "" | RowState)}
              >
                <option value="">Tous les états</option>
                {(Object.keys(STATE_LABEL) as RowState[]).map((s) => (
                  <option key={s} value={s}>
                    {STATE_LABEL[s]}
                  </option>
                ))}
              </select>
              <ColumnPicker
                order={prefs.order}
                visible={prefs.visible}
                labelOf={(k) => COLUMN_LABELS[k]}
                onToggle={toggle}
                onReorder={reorder}
              />
            </div>

            <div className="table-wrap">
              <table className="handover-table">
                <thead>
                  <tr>
                    <th colSpan={1 + refColumns.length} className="handover-side-current">
                      Mandat actuel — {context.current_year}
                    </th>
                    <th colSpan={showFuturePole ? 4 : 3} className="handover-side-next">
                      Mandat suivant — {context.next_year}
                    </th>
                  </tr>
                  <tr>
                    <th>Membre</th>
                    {refColumns.map((k) => (
                      <th key={k}>{COLUMN_LABELS[k]}</th>
                    ))}
                    <th className="handover-split">Décision</th>
                    <th>Futur poste</th>
                    {showFuturePole ? <th>Futur pôle</th> : null}
                    <th>Statut prévu</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Added lines come first: a new mandate is created at the top of the
                      table, where it stays in sight while it is being filled in. */}
                  {visibleAdditions.map((addition) => {
                    const state = additionState(addition);
                    const position = addition.position_id
                      ? positionById.get(addition.position_id)
                      : undefined;
                    const existing = addition.member_id
                      ? existingNextByMember.get(addition.member_id)
                      : undefined;
                    return (
                      <tr key={addition.key} className={`handover-row-${state}`}>
                        <td>
                          {addition.member_id ? (
                            <span className="inline-flex">
                              <Link to={`/members/${addition.member_id}`}>
                                {addition.member_label}
                              </Link>
                              <button
                                type="button"
                                className="icon-btn"
                                aria-label="Changer de membre"
                                title="Changer de membre"
                                onClick={() =>
                                  patchAddition(addition.key, {
                                    member_id: null,
                                    member_label: null,
                                  })
                                }
                              >
                                ✕
                              </button>
                            </span>
                          ) : (
                            <MemberSearchSelect
                              id={`addition-member-${addition.key}`}
                              value={null}
                              onChange={(member: Member | null) =>
                                member
                                  ? patchAddition(addition.key, {
                                      member_id: member.id,
                                      member_label:
                                        `${member.first_name ?? ""} ${member.last_name ?? ""}`.trim() ||
                                        member.email,
                                    })
                                  : undefined
                              }
                            />
                          )}
                          {addition.member_id &&
                          (memberIdUses.get(addition.member_id) ?? 0) > 1 ? (
                            <div>
                              <Badge variant="danger">Déjà présent dans la liste</Badge>
                            </div>
                          ) : null}
                        </td>
                        {refColumns.map((k) => refCell(null, k))}
                        {/* An added line has no decision to take — it is always "Nouveau" — so
                            the only thing left to do with it is drop it. The table is a form,
                            not an entity list: "Supprimer" removes an unsubmitted draft row
                            from local state, which is why it sits here rather than in a
                            trailing RowActions cell that every reference row would carry empty. */}
                        <td className="handover-split">
                          <span className="inline-flex">
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() =>
                                setAdditions((prev) =>
                                  prev.filter((a) => a.key !== addition.key),
                                )
                              }
                            >
                              Supprimer
                            </Button>
                            <Badge variant="primary">Nouveau</Badge>
                          </span>
                        </td>
                        <td>
                          <PositionSearchSelect
                            id={`addition-position-${addition.key}`}
                            value={addition.position_id ?? ""}
                            onChange={(id) =>
                              patchAddition(addition.key, { position_id: id || null })
                            }
                          />
                          {existing ? (
                            <div>
                              <Badge
                                variant={
                                  existing.position_id === addition.position_id
                                    ? "neutral"
                                    : "warning"
                                }
                              >
                                {existing.position_id === addition.position_id
                                  ? "Déjà créé"
                                  : `Existant : ${existing.position}`}
                              </Badge>
                            </div>
                          ) : null}
                        </td>
                        {showFuturePole ? <td>{poleLabel(position?.pole ?? null)}</td> : null}
                        <td>
                          <select
                            aria-label="Statut prévu"
                            value={addition.planned_status}
                            onChange={(e) =>
                              patchAddition(addition.key, {
                                planned_status: e.target.value as MemberStatus,
                              })
                            }
                          >
                            {STATUS_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}

                  {visibleRows.map((row) => {
                    const d = decisions[row.mandate_id] ?? EMPTY_DECISION;
                    const state = rowState(row);
                    const targetPositionId =
                      d.decision === "keep"
                        ? row.position_id
                        : d.decision === "change"
                          ? d.position_id
                          : null;
                    const targetPosition = targetPositionId
                      ? positionById.get(targetPositionId)
                      : undefined;
                    const existing = existingNextByMember.get(row.member_id);
                    return (
                      <tr key={row.mandate_id} className={`handover-row-${state}`}>
                        <td>
                          <Link to={`/members/${row.member_id}`}>{rowLabel(row)}</Link>
                        </td>
                        {refColumns.map((k) => refCell(row, k))}
                        <td className="handover-split">
                          <SegmentedControl<HandoverDecisionKind>
                            ariaLabel={`Décision pour ${rowLabel(row)}`}
                            value={d.decision}
                            options={DECISION_OPTIONS}
                            onChange={(kind) => setDecision(row.mandate_id, row.member_id, kind)}
                          />
                        </td>
                        <td>
                          {d.decision === "change" ? (
                            <PositionSearchSelect
                              id={`position-${row.mandate_id}`}
                              value={d.position_id ?? ""}
                              onChange={(id) => setRowPosition(row.mandate_id, id)}
                            />
                          ) : d.decision === "keep" ? (
                            <span>{row.position}</span>
                          ) : d.decision === "leave" ? (
                            <span className="text-muted">Aucun mandat</span>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                          {existing && d.decision && d.decision !== "leave" ? (
                            <div>
                              <Badge
                                variant={
                                  existing.position_id === targetPositionId
                                    ? "neutral"
                                    : "warning"
                                }
                                title={`Un mandat ${context.next_year} existe déjà pour cette personne (${existing.position}).`}
                              >
                                {existing.position_id === targetPositionId
                                  ? "Déjà créé"
                                  : `Existant : ${existing.position}`}
                              </Badge>
                            </div>
                          ) : null}
                          {existing && d.decision === "leave" ? (
                            <div>
                              <Badge
                                variant="danger"
                                title={`Un mandat ${context.next_year} existe déjà (${existing.position}) : supprimez-le depuis la page Mandats ou changez la décision.`}
                              >
                                Conflit : mandat {context.next_year} existant
                              </Badge>
                            </div>
                          ) : null}
                        </td>
                        {showFuturePole ? (
                          <td>
                            {d.decision === "leave" ? (
                              <span className="text-muted">—</span>
                            ) : (
                              poleLabel(
                                targetPosition?.pole ?? (d.decision === "keep" ? row.pole : null),
                              )
                            )}
                          </td>
                        ) : null}
                        <td>
                          {d.decision ? (
                            <select
                              aria-label={`Statut prévu de ${rowLabel(row)}`}
                              value={d.planned_status ?? "active"}
                              onChange={(e) =>
                                setRowStatus(row.mandate_id, e.target.value as MemberStatus)
                              }
                            >
                              {STATUS_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}

                  {visibleRows.length === 0 && visibleAdditions.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4 + refColumns.length + (showFuturePole ? 1 : 0)}
                        className="text-muted"
                      >
                        {totalCount === 0
                          ? `Aucun mandat sur l'année ${context.current_year}. Utilisez « Ajouter un futur mandat » pour créer les mandats ${context.next_year}.`
                          : "Aucune ligne ne correspond aux filtres."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </QueryBoundary>

      <p className="page-footnote">
        Départ : le statut prévu est prérempli à « alumni » si la personne a déjà occupé un poste
        au conseil d'administration, à « désactivé » sinon.
      </p>

      {resumePrompt && ctx ? (
        <ResumeDraftDialog
          draft={resumePrompt}
          nextYear={ctx.next_year}
          busy={restartMutation.isPending}
          error={restartMutation.error}
          onResume={() => resumeDraft(resumePrompt)}
          onRestart={() => restartMutation.mutate()}
          onQuit={() => navigate("/mandate")}
        />
      ) : null}

      {plan ? (
        <HandoverSummaryDialog
          plan={plan}
          busy={commitMutation.isPending}
          error={commitMutation.error}
          onConfirm={() => commitMutation.mutate(buildPlanRequest())}
          onCancel={() => {
            setPlan(null);
            commitMutation.reset();
          }}
        />
      ) : null}

      {committed && ctx ? (
        <Modal
          title="Passation enregistrée"
          onClose={() => navigate("/mandate")}
          footer={
            <Button variant="primary" onClick={() => navigate("/mandate")}>
              Retour aux mandats
            </Button>
          }
        >
          <p>
            Les mandats {ctx.next_year} ont été enregistrés. Les statuts prévus seront appliqués
            automatiquement le <strong>{formatDate(ctx.apply_on)}</strong> ; jusqu'à cette date,
            les membres conservent leur statut et leur accès actuels.
          </p>
        </Modal>
      ) : null}

      {confirmQuit ? (
        <ConfirmDialog
          title="Quitter l'utilitaire de passation"
          danger={false}
          confirmLabel="Quitter"
          busy={quitMutation.isPending}
          error={quitMutation.error}
          message="Le brouillon est enregistré avant de quitter : vous pourrez reprendre la préparation au même point en rouvrant l'utilitaire."
          onConfirm={() => quitMutation.mutate()}
          onCancel={() => {
            setConfirmQuit(false);
            quitMutation.reset();
          }}
        />
      ) : null}

      {confirmCancel ? (
        <ConfirmDialog
          title="Annuler la préparation"
          confirmLabel="Annuler la préparation"
          message="Le brouillon de préparation sera définitivement supprimé et aucun changement ne sera enregistré. Les mandats et statuts existants ne sont pas affectés."
          busy={restartMutation.isPending}
          error={restartMutation.error}
          onConfirm={() =>
            restartMutation.mutate(undefined, { onSuccess: () => navigate("/mandate") })
          }
          onCancel={() => setConfirmCancel(false)}
        />
      ) : null}
    </div>
  );
}

/**
 * Shown when a stored draft exists on opening: resume it (« reprendre au même point »),
 * restart from scratch, or leave. A draft prepared for a different mandate year (the
 * changeover happened since) can only be discarded.
 */
function ResumeDraftDialog({
  draft,
  nextYear,
  busy,
  error,
  onResume,
  onRestart,
  onQuit,
}: {
  draft: HandoverDraft;
  nextYear: string;
  busy: boolean;
  error: unknown;
  onResume: () => void;
  onRestart: () => void;
  onQuit: () => void;
}) {
  const sameYear = draft.target_year === nextYear;
  const completed = draft.completed_at !== null;
  return (
    <Modal
      title="Préparation existante"
      onClose={onQuit}
      footer={
        <>
          <Button onClick={onQuit} disabled={busy}>
            Quitter
          </Button>
          <Button variant="danger" onClick={onRestart} disabled={busy}>
            {busy ? "…" : "Repartir de zéro"}
          </Button>
          {sameYear ? (
            <Button variant="primary" onClick={onResume} disabled={busy}>
              Reprendre au même point
            </Button>
          ) : null}
        </>
      }
    >
      {error ? <div className="alert alert-error">Échec de la suppression du brouillon.</div> : null}
      <p>
        {completed
          ? `Une passation pour ${draft.target_year} a déjà été menée à son terme et enregistrée `
          : `Une préparation pour ${draft.target_year} est en cours `}
        (dernière modification le{" "}
        {new Date(draft.updated_at).toLocaleString("fr-FR", {
          dateStyle: "long",
          timeStyle: "short",
        })}
        ).
      </p>
      {sameYear ? (
        <p>
          Vous pouvez reprendre les changements au même point, ou repartir de zéro (le brouillon
          sera supprimé — les mandats et statuts déjà enregistrés ne sont pas affectés).
        </p>
      ) : (
        <p>
          Cette préparation concerne une autre année de mandat que {nextYear} : elle ne peut pas
          être reprise, seul un nouveau départ est possible.
        </p>
      )}
    </Modal>
  );
}
