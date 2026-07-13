import { memo, useCallback, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { mandateApi } from "../../../api/mandate";
import { useHandoverContext, useHandoverDraft } from "../../../hooks/useMandate";
import { usePoles } from "../../../hooks/usePoles";
import { usePositions } from "../../../hooks/usePositions";
import { useAuth } from "../../../auth/AuthContext";
import { Badge } from "../../../components/Badge";
import { Button } from "../../../components/Button";
import { DeleteButton } from "../../../components/DeleteButton";
import { PlusIcon } from "../../../components/Icons";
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
import { useDraftUtility } from "../../../hooks/useDraftUtility";
import { HandoverSummaryDialog } from "./HandoverSummaryDialog";
import type {
  ExistingFutureMandate,
  HandoverDecisionKind,
  HandoverDraft,
  HandoverDraftPayload,
  HandoverPlanRequest,
  HandoverPreviewResponse,
  HandoverRow,
  Member,
  MemberStatus,
  Position,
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
  const boardIds = useMemo(() => new Set(ctx?.board_member_ids ?? []), [ctx]);
  const existingNextByMember = useMemo(
    () => new Map((ctx?.existing_next ?? []).map((m) => [m.member_id, m])),
    [ctx],
  );

  // --- Working state ---------------------------------------------------------------
  const [decisions, setDecisions] = useState<Record<string, RowDecision>>({});
  const [additions, setAdditions] = useState<AdditionRow[]>([]);

  // --- Draft <-> state -------------------------------------------------------------

  const applyDraft = useCallback(
    (stored: HandoverDraft) => {
      if (!ctx) return;
      const known = new Set(ctx.rows.map((r) => r.mandate_id));
      const cleaned: Record<string, RowDecision> = {};
      for (const [mandateId, value] of Object.entries(stored.payload.decisions ?? {})) {
        if (!known.has(mandateId)) continue; // mandate deleted since the draft was saved
        cleaned[mandateId] = {
          decision: value.decision ?? null,
          position_id: value.position_id ?? null,
          planned_status: value.planned_status ?? null,
        };
      }
      setDecisions(cleaned);
      setAdditions(
        (stored.payload.additions ?? []).map((a) => ({
          key: a.key || nextAdditionKey(),
          member_id: a.member_id ?? null,
          member_label: a.member_label ?? null,
          position_id: a.position_id ?? null,
          planned_status: a.planned_status ?? "active",
        })),
      );
    },
    [ctx],
  );

  const resetState = useCallback(() => {
    setDecisions({});
    setAdditions([]);
  }, []);

  // --- Brouillon serveur ---------------------------------------------------------------
  // Reprise à l'ouverture, autosauvegarde (débouncée, dédupliquée, sérialisée, versionnée),
  // sortie qui attend l'écriture, conflit d'écriture : tout est dans useDraftUtility, partagé
  // mot pour mot avec l'import de membres.
  const draft = useDraftUtility<HandoverDraft, HandoverDraftPayload>({
    draftQuery,
    ready: ctx !== null,
    payload: ctx ? { decisions, additions } : null,
    save: (payload, version) => mandateApi.saveHandoverDraft(ctx!.next_year, payload, version),
    remove: () => mandateApi.deleteHandoverDraft(),
    applyDraft,
    resetState,
    exitTo: "/mandate",
    restartLabel: "Repartir de zéro",
  });
  const initialized = draft.initialized;

  // --- Row mutations -----------------------------------------------------------------
  // Ces quatre-là sont des props de lignes mémoïsées : leur identité doit être stable, sans quoi
  // toute la table se re-rendrait à chaque frappe — exactement ce que la mémoïsation évite (voir
  // le commentaire de HandoverRowLine). D'où `useCallback` + les `set…` fonctionnels, qui n'ont
  // besoin d'aucune dépendance sur l'état courant.

  const setDecision = useCallback(
    (mandateId: string, memberId: string, kind: HandoverDecisionKind) => {
      setDecisions((prev) => {
        const current = prev[mandateId] ?? EMPTY_DECISION;
        return {
          ...prev,
          [mandateId]: {
            decision: kind,
            // Switching away from "change" drops the picked position; the planned status
            // is (re)prefilled from the decision, then stays freely editable.
            position_id: kind === "change" ? current.position_id : null,
            // Default planned status: stay -> actif; leave -> alumni for anyone who ever held
            // a board (CA) position, désactivé otherwise (cahier de la passation, §6).
            planned_status:
              kind === "leave" ? (boardIds.has(memberId) ? "alumni" : "disabled") : "active",
          },
        };
      });
    },
    [boardIds],
  );

  const setRowPosition = useCallback((mandateId: string, positionId: string) => {
    setDecisions((prev) => ({
      ...prev,
      [mandateId]: { ...(prev[mandateId] ?? EMPTY_DECISION), position_id: positionId || null },
    }));
  }, []);

  const setRowStatus = useCallback((mandateId: string, status: MemberStatus) => {
    setDecisions((prev) => ({
      ...prev,
      [mandateId]: { ...(prev[mandateId] ?? EMPTY_DECISION), planned_status: status },
    }));
  }, []);

  const patchAddition = useCallback((key: string, patch: Partial<AdditionRow>) => {
    setAdditions((prev) => prev.map((a) => (a.key === key ? { ...a, ...patch } : a)));
  }, []);

  const removeAddition = useCallback((key: string) => {
    setAdditions((prev) => prev.filter((a) => a.key !== key));
  }, []);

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
  // Mémoïsé : c'est une prop de chaque ligne (mémoïsée), et un tableau reconstruit à chaque
  // rendu suffirait à toutes les re-rendre à chaque frappe.
  const refColumns = useMemo(
    () => prefs.order.filter((k) => k !== "future_pole" && prefs.visible.includes(k)),
    [prefs.order, prefs.visible],
  );
  const showFuturePole = prefs.visible.includes("future_pole");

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
      await draft.flushBeforeCommit();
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
      draft.markCommitted(); // committed: nothing left to autosave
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

      {/* Échec d'autosauvegarde et conflit d'écriture : rendus par l'utilitaire de brouillon. */}
      {draft.banners}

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
                className="btn-icon"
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
                <PlusIcon />
                Ajouter un futur mandat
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
                  {visibleAdditions.map((addition) => (
                    <AdditionRowLine
                      key={addition.key}
                      addition={addition}
                      state={additionState(addition)}
                      duplicate={
                        !!addition.member_id &&
                        (memberIdUses.get(addition.member_id) ?? 0) > 1
                      }
                      existing={
                        addition.member_id
                          ? existingNextByMember.get(addition.member_id)
                          : undefined
                      }
                      refColumns={refColumns}
                      showFuturePole={showFuturePole}
                      poleNameByCode={poleNameByCode}
                      positionById={positionById}
                      onPatch={patchAddition}
                      onRemove={removeAddition}
                    />
                  ))}

                  {visibleRows.map((row) => (
                    <HandoverRowLine
                      key={row.mandate_id}
                      row={row}
                      decision={decisions[row.mandate_id] ?? EMPTY_DECISION}
                      state={rowState(row)}
                      existing={existingNextByMember.get(row.member_id)}
                      nextYear={context.next_year}
                      refColumns={refColumns}
                      showFuturePole={showFuturePole}
                      poleNameByCode={poleNameByCode}
                      positionById={positionById}
                      onDecision={setDecision}
                      onPosition={setRowPosition}
                      onStatus={setRowStatus}
                    />
                  ))}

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
        Le statut d'une personne qui quitte la structure est automatiquement mis à « alumni » si 
        la personne a déjà occupé un poste au conseil d'administration, à « désactivé » sinon.
      </p>

      {draft.resumePrompt && ctx ? (
        <ResumeDraftDialog
          draft={draft.resumePrompt}
          nextYear={ctx.next_year}
          busy={draft.restart.isPending}
          error={draft.restart.error}
          onResume={() => draft.resume(draft.resumePrompt as HandoverDraft)}
          onRestart={() => draft.restart.mutate()}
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
          busy={draft.quit.isPending}
          error={draft.quit.error}
          message="Le brouillon est enregistré avant de quitter : vous pourrez reprendre la préparation au même point en rouvrant l'utilitaire."
          onConfirm={() => draft.quit.mutate()}
          onCancel={() => {
            setConfirmQuit(false);
            draft.quit.reset();
          }}
        />
      ) : null}

      {confirmCancel ? (
        <ConfirmDialog
          title="Annuler la préparation"
          confirmLabel="Annuler la préparation"
          message="Le brouillon de préparation sera définitivement supprimé et aucun changement ne sera enregistré. Les mandats et statuts existants ne sont pas affectés."
          busy={draft.restart.isPending}
          error={draft.restart.error}
          onConfirm={() =>
            draft.restart.mutate(undefined, { onSuccess: () => navigate("/mandate") })
          }
          onCancel={() => setConfirmCancel(false)}
        />
      ) : null}
    </div>
  );
}

// --- Lignes du tableau ------------------------------------------------------------------

function poleLabelOf(poleNameByCode: Map<string, string>, code: string | null | undefined): string {
  return code ? (poleNameByCode.get(code) ?? code) : "—";
}

/** Les colonnes « mandat actuel ». `row === null` : ligne ajoutée — elle n'a pas de mandat. */
function RefCells({
  row,
  columns,
  poleNameByCode,
}: {
  row: HandoverRow | null;
  columns: string[];
  poleNameByCode: Map<string, string>;
}) {
  return (
    <>
      {columns.map((key) => {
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
            return <td key={key}>{poleLabelOf(poleNameByCode, row.pole)}</td>;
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
      })}
    </>
  );
}

/**
 * Une ligne du tableau de passation.
 *
 * Mémoïsée pour la même raison que `ImportRow` de l'import de membres, où la mesure est
 * documentée : sans cela, changer une seule décision re-rendait toute la table — et avec elle
 * un `SegmentedControl` et un `PositionSearchSelect` par ligne, soit ce que la page a de plus
 * cher à rendre.
 *
 * D'où la contrainte sur les props : chacune est soit une primitive, soit une valeur d'identité
 * stable — `row` (venu du contexte, jamais recréé), `decision` (seule celle de la ligne modifiée
 * devient un nouvel objet), les Map mémoïsées, `refColumns` mémoïsé, et les gestionnaires
 * `useCallback`. Ajoutez une prop reconstruite à chaque rendu — un objet littéral, une flèche
 * en ligne — et la mémoïsation cesse silencieusement de servir à quelque chose.
 */
const HandoverRowLine = memo(function HandoverRowLine({
  row,
  decision,
  state,
  existing,
  nextYear,
  refColumns,
  showFuturePole,
  poleNameByCode,
  positionById,
  onDecision,
  onPosition,
  onStatus,
}: {
  row: HandoverRow;
  decision: RowDecision;
  state: RowState;
  existing: ExistingFutureMandate | undefined;
  nextYear: string;
  refColumns: string[];
  showFuturePole: boolean;
  poleNameByCode: Map<string, string>;
  positionById: Map<string, Position>;
  onDecision: (mandateId: string, memberId: string, kind: HandoverDecisionKind) => void;
  onPosition: (mandateId: string, positionId: string) => void;
  onStatus: (mandateId: string, status: MemberStatus) => void;
}) {
  const d = decision;
  const targetPositionId =
    d.decision === "keep" ? row.position_id : d.decision === "change" ? d.position_id : null;
  const targetPosition = targetPositionId ? positionById.get(targetPositionId) : undefined;

  return (
    <tr className={`handover-row-${state}`}>
      <td>
        <Link to={`/members/${row.member_id}`}>{rowLabel(row)}</Link>
      </td>
      <RefCells row={row} columns={refColumns} poleNameByCode={poleNameByCode} />
      <td className="handover-split">
        <SegmentedControl<HandoverDecisionKind>
          ariaLabel={`Décision pour ${rowLabel(row)}`}
          value={d.decision}
          options={DECISION_OPTIONS}
          onChange={(kind) => onDecision(row.mandate_id, row.member_id, kind)}
        />
      </td>
      <td>
        {d.decision === "change" ? (
          <PositionSearchSelect
            id={`position-${row.mandate_id}`}
            value={d.position_id ?? ""}
            onChange={(id) => onPosition(row.mandate_id, id)}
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
              variant={existing.position_id === targetPositionId ? "neutral" : "warning"}
              title={`Un mandat ${nextYear} existe déjà pour cette personne (${existing.position}).`}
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
              title={`Un mandat ${nextYear} existe déjà (${existing.position}) : supprimez-le depuis la page Mandats ou changez la décision.`}
            >
              Conflit : mandat {nextYear} existant
            </Badge>
          </div>
        ) : null}
      </td>
      {showFuturePole ? (
        <td>
          {d.decision === "leave" ? (
            <span className="text-muted">—</span>
          ) : (
            poleLabelOf(
              poleNameByCode,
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
            onChange={(e) => onStatus(row.mandate_id, e.target.value as MemberStatus)}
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
});

/** Une ligne « futur mandat ajouté ». Mémoïsée pour les mêmes raisons (cf. HandoverRowLine). */
const AdditionRowLine = memo(function AdditionRowLine({
  addition,
  state,
  duplicate,
  existing,
  refColumns,
  showFuturePole,
  poleNameByCode,
  positionById,
  onPatch,
  onRemove,
}: {
  addition: AdditionRow;
  state: RowState;
  duplicate: boolean;
  existing: ExistingFutureMandate | undefined;
  refColumns: string[];
  showFuturePole: boolean;
  poleNameByCode: Map<string, string>;
  positionById: Map<string, Position>;
  onPatch: (key: string, patch: Partial<AdditionRow>) => void;
  onRemove: (key: string) => void;
}) {
  const position = addition.position_id ? positionById.get(addition.position_id) : undefined;

  return (
    <tr className={`handover-row-${state}`}>
      <td>
        {addition.member_id ? (
          <span className="inline-flex">
            <Link to={`/members/${addition.member_id}`}>{addition.member_label}</Link>
            <button
              type="button"
              className="icon-btn"
              aria-label="Changer de membre"
              title="Changer de membre"
              onClick={() => onPatch(addition.key, { member_id: null, member_label: null })}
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
                ? onPatch(addition.key, {
                    member_id: member.id,
                    member_label:
                      `${member.first_name ?? ""} ${member.last_name ?? ""}`.trim() ||
                      member.email,
                  })
                : undefined
            }
          />
        )}
        {duplicate ? (
          <div>
            <Badge variant="danger">Déjà présent dans la liste</Badge>
          </div>
        ) : null}
      </td>
      <RefCells row={null} columns={refColumns} poleNameByCode={poleNameByCode} />
      {/* An added line has no decision to take — it is always "Nouveau" — so the only thing
          left to do with it is drop it. The table is a form, not an entity list: "Supprimer"
          removes an unsubmitted draft row from local state, which is why it sits here rather
          than in a trailing RowActions cell that every reference row would carry empty. */}
      <td className="handover-split">
        <span className="inline-flex">
          <DeleteButton label="cette ligne" onClick={() => onRemove(addition.key)} />
          <Badge variant="primary">Nouveau</Badge>
        </span>
      </td>
      <td>
        <PositionSearchSelect
          id={`addition-position-${addition.key}`}
          value={addition.position_id ?? ""}
          onChange={(id) => onPatch(addition.key, { position_id: id || null })}
        />
        {existing ? (
          <div>
            <Badge
              variant={existing.position_id === addition.position_id ? "neutral" : "warning"}
            >
              {existing.position_id === addition.position_id
                ? "Déjà créé"
                : `Existant : ${existing.position}`}
            </Badge>
          </div>
        ) : null}
      </td>
      {showFuturePole ? <td>{poleLabelOf(poleNameByCode, position?.pole ?? null)}</td> : null}
      <td>
        <select
          aria-label="Statut prévu"
          value={addition.planned_status}
          onChange={(e) =>
            onPatch(addition.key, { planned_status: e.target.value as MemberStatus })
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
});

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
