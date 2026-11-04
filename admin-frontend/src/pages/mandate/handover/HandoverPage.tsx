import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Button,
  ConfirmDialog,
  DataTableSelectFilter,
  DataTableToolbar,
  DataTableViewOptions,
  PageContainer,
  PageHeader,
  QueryBoundary,
  SectionCard,
  Skeleton,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  accorde,
  compte,
  formaterDate,
  participe,
  useColumnPrefs,
} from "@etic-insa/ui";
import type { DataTableViewOptionsColonne } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { mandateApi } from "../../../api/mandate";
import { useHandoverContext, useHandoverDraft } from "../../../hooks/useMandate";
import { usePoles } from "../../../hooks/usePoles";
import { usePositions } from "../../../hooks/usePositions";
import { useAuth } from "../../../auth/AuthContext";
import { useDraftUtility } from "../../../hooks/useDraftUtility";
import { SkeletonInline, SkeletonLine, SkeletonStatus } from "../../../components/Skeletons";
import { HandoverSummaryDialog } from "./HandoverSummaryDialog";
import { HandoverDoneDialog, HandoverResumeDialog } from "./HandoverDialogs";
import { AdditionRowLine, HandoverRowLine, SPLIT_CLASS } from "./HandoverRows";
import { COLUMN_KEYS, COLUMN_LABELS, EMPTY_DECISION, STATE_LABEL, nextAdditionKey } from "./handoverModel";
import { personDisplayName } from "../../../utils/memberName";
import type { AdditionRow, RowDecision, RowState } from "./handoverModel";
import type {
  HandoverDecisionKind,
  HandoverDraft,
  HandoverDraftPayload,
  HandoverPlanRequest,
  HandoverPreviewResponse,
  HandoverRow,
  MemberStatus,
} from "../../../types/api";

const DEFAULT_VISIBLE = ["position", "member_status"];

// Le tableau de passation est rendu à la main (deux rangées d'en-tête, lignes mémoïsées) : le
// sélecteur de colonnes de la bibliothèque reçoit ses colonnes sans instance `useDataTable`.
const PICKER_COLUMNS: DataTableViewOptionsColonne[] = COLUMN_KEYS.map((key) => ({
  id: key,
  libelle: COLUMN_LABELS[key],
}));

const STATE_FILTER_OPTIONS = (Object.keys(STATE_LABEL) as RowState[]).map((s) => ({
  valeur: s,
  libelle: STATE_LABEL[s],
}));

/** Lignes fantômes du tableau pendant le chargement du contexte. */
const LIGNES_CHARGEMENT = 10;

/**
 * La description de l'en-tête pendant le chargement du contexte : la phrase chargée (années,
 * date d'application des statuts) tient sur une ligne au bureau, sur trois sur téléphone. Des
 * `span` : elle est rendue dans le `<p>` de `PageHeader`.
 */
function DescriptionEnChargement() {
  const barre = (largeur: string, ligne = "flex") => (
    <span className={`${ligne} h-5 items-center`}>
      <SkeletonInline className={`h-4 ${largeur}`} />
    </span>
  );
  return (
    <span aria-hidden className="flex flex-col">
      {barre("w-full max-w-2xl")}
      {barre("w-full", "flex sm:hidden")}
      {barre("w-2/3", "flex sm:hidden")}
    </span>
  );
}

export function HandoverPage() {
  const { hasPermission } = useAuth();
  const allowed =
    hasPermission("eticmembers.org.manage") && hasPermission("eticmembers.members.manage");
  if (!allowed) {
    return (
      <PageContainer>
        <Alert variant="info">
          <AlertDescription>
            Vous n'avez pas les permissions nécessaires (eticmembers.org.manage et
            eticmembers.members.manage) pour accéder à l'utilitaire de passation.
          </AlertDescription>
        </Alert>
      </PageContainer>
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
  const ownId = useAuth().me?.member_id;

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

  const [decisions, setDecisions] = useState<Record<string, RowDecision>>({});
  const [additions, setAdditions] = useState<AdditionRow[]>([]);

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

  // Reprise à l'ouverture, autosauvegarde (débouncée, dédupliquée, sérialisée, versionnée),
  // sortie qui attend l'écriture, conflit d'écriture : tout est dans useDraftUtility, partagé
  // mot pour mot avec l'import de membres.
  // Mémoïsé : l'autosauvegarde sérialise ce payload, et ne le refait que s'il change d'identité.
  const draftPayload = useMemo(
    () => (ctx ? { decisions, additions } : null),
    [ctx, decisions, additions],
  );
  const draft = useDraftUtility<HandoverDraft, HandoverDraftPayload>({
    draftQuery,
    ready: ctx !== null,
    payload: draftPayload,
    save: (payload, version) => mandateApi.saveHandoverDraft(ctx!.next_year, payload, version),
    remove: () => mandateApi.deleteHandoverDraft(),
    applyDraft,
    resetState,
    exitTo: "/mandate",
    restartLabel: "Repartir de zéro",
  });
  const initialized = draft.initialized;

  // Ces quatre-là sont des props de lignes mémoïsées : leur identité doit être stable, sans quoi
  // toute la table se re-rendrait à chaque frappe — exactement ce que la mémoïsation évite (voir
  // le commentaire de HandoverRowLine). D'où `useCallback` + les `set…` fonctionnels, qui n'ont
  // besoin d'aucune dépendance sur l'état courant.

  const setDecision = useCallback(
    (mandateId: string, memberId: string, kind: HandoverDecisionKind) => {
      const leaveStatus = (id: string) =>
        boardIds.has(id) || id === ownId ? "alumni" : "disabled";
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
            // a board (CA) position, désactivé otherwise (cahier de la passation, §6). The
            // admin's own account defaults to alumni too: disabling oneself is allowed here,
            // but must be chosen, not prefilled.
            planned_status: kind === "leave" ? leaveStatus(memberId) : "active",
          },
        };
      });
    },
    [boardIds, ownId],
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

  const [search, setSearch] = useState("");
  const [poleFilter, setPoleFilter] = useState("");
  const [stateFilter, setStateFilter] = useState<"" | RowState>("");

  const visibleRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (ctx?.rows ?? []).filter((row) => {
      if (needle && !`${personDisplayName(row)} ${row.email}`.toLowerCase().includes(needle)) return false;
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

  // Storage key versioned: the previous release had "Poste actuel" as a fixed column, so a
  // stored preference from it lists neither the key nor its visibility — reusing the key
  // would leave the column hidden for anyone who already opened the utility.
  const { ordre, visibles, optionsTableau } = useColumnPrefs({
    cle: "handover-columns-v2",
    colonnes: COLUMN_KEYS,
    visiblesParDefaut: DEFAULT_VISIBLE,
  });
  // Mémoïsé : c'est une prop de chaque ligne (mémoïsée), et un tableau reconstruit à chaque
  // rendu suffirait à toutes les re-rendre à chaque frappe.
  const refColumns = useMemo(
    () => ordre.filter((k) => k !== "future_pole" && visibles.includes(k)),
    [ordre, visibles],
  );
  const showFuturePole = visibles.includes("future_pole");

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
          untreated > 0
            ? `${compte(untreated, "ligne")} non ${participe("traité", untreated, true)}`
            : null,
          invalidCount > 0
            ? `${compte(invalidCount, "ligne")} ${accorde(invalidCount, "invalide")}`
            : null,
        ]
          .filter(Boolean)
          .join(" et ") + " : chaque personne doit être marquée avant l'enregistrement.",
      );
      return;
    }
    setValidationMessage(null);
    previewMutation.mutate(buildPlanRequest());
  }

  function addFutureMandate() {
    setAdditions((prev) => [
      // Prepended, not appended: the new line appears at the top of the table, in sight,
      // instead of below several dozen rows.
      {
        key: nextAdditionKey(),
        member_id: null,
        member_label: null,
        position_id: null,
        planned_status: "active",
      },
      ...prev,
    ]);
  }

  const activeFilterCount = (poleFilter ? 1 : 0) + (stateFilter ? 1 : 0);
  // Membre, décision, futur poste, statut prévu, plus les colonnes affichées.
  const columnCount = 4 + refColumns.length + (showFuturePole ? 1 : 0);

  // La carte des futurs mandats, chargée ou non (`ctx` nul pendant le chargement du contexte) :
  // même carte, même barre d'outils, mêmes en-têtes, avec les années, le décompte et les
  // lignes en barres. Les deux formes gardent leurs éléments aux mêmes places : la barre
  // d'outils reste montée à l'arrivée des données.
  const carte = () => (
    <SectionCard
      titre={
        <span className="inline-flex flex-wrap items-center gap-2">
          {ctx ? (
            <>
              {`Futurs mandats ${ctx.next_year}`}
              <StatusBadge ton={treatedCount === totalCount ? "success" : "warning"}>
                {treatedCount} / {totalCount} traitées
              </StatusBadge>
              {invalidCount > 0 ? (
                <StatusBadge ton="destructive">{compte(invalidCount, "invalide")}</StatusBadge>
              ) : null}
            </>
          ) : (
            // Comme le titre réel : l'année suit le texte dans la même ligne de texte (elle
            // passe à la ligne avec lui sur un téléphone), le badge est à part.
            <>
              <span>
                Futurs mandats <SkeletonInline className="h-4 w-20" />
              </span>
              <Skeleton aria-hidden className="h-5 w-28 rounded-full" />
            </>
          )}
        </span>
      }
      actions={
        <Button variant="outline" disabled={!ctx} onClick={addFutureMandate}>
          <PlusIcon data-icon="inline-start" />
          Ajouter un futur mandat
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {ctx ? null : <SkeletonStatus />}
        {validationMessage ? (
          <Alert variant="destructive">
            <AlertDescription>{validationMessage}</AlertDescription>
          </Alert>
        ) : null}

        <DataTableToolbar
          recherche={{
            valeur: search,
            onValeurChange: setSearch,
            placeholder: "Rechercher par nom…",
            libelle: "Rechercher par nom",
          }}
          filtres={
            <>
              <DataTableSelectFilter
                libelle="Filtrer par pôle"
                libelleTous="Tous les pôles"
                valeur={poleFilter || null}
                onValeurChange={(valeur) => setPoleFilter(valeur ?? "")}
                options={(polesQuery.data?.items ?? []).map((p) => ({
                  valeur: p.code,
                  libelle: p.name,
                }))}
              />
              <DataTableSelectFilter
                libelle="Filtrer par état"
                libelleTous="Tous les états"
                valeur={stateFilter || null}
                onValeurChange={(valeur) => setStateFilter((valeur ?? "") as "" | RowState)}
                options={STATE_FILTER_OPTIONS}
              />
            </>
          }
          filtresActifs={activeFilterCount}
          onReinitialiser={() => {
            setPoleFilter("");
            setStateFilter("");
          }}
        >
          <DataTableViewOptions colonnes={PICKER_COLUMNS} {...optionsTableau} />
        </DataTableToolbar>

        <Table aria-busy={ctx === null || undefined}>
          <TableHeader>
            <TableRow>
              <TableHead
                colSpan={1 + refColumns.length}
                className="bg-muted/50 text-center font-semibold text-muted-foreground"
              >
                Mandat actuel —{" "}
                {ctx ? ctx.current_year : <SkeletonInline className="h-4 w-20" />}
              </TableHead>
              <TableHead
                colSpan={showFuturePole ? 4 : 3}
                className={`${SPLIT_CLASS} bg-muted/50 text-center font-semibold`}
              >
                Mandat suivant —{" "}
                {ctx ? ctx.next_year : <SkeletonInline className="h-4 w-20" />}
              </TableHead>
            </TableRow>
            <TableRow>
              <TableHead>Membre</TableHead>
              {refColumns.map((k) => (
                <TableHead key={k}>{COLUMN_LABELS[k as keyof typeof COLUMN_LABELS]}</TableHead>
              ))}
              <TableHead className={SPLIT_CLASS}>Décision</TableHead>
              <TableHead>Futur poste</TableHead>
              {showFuturePole ? <TableHead>Futur pôle</TableHead> : null}
              <TableHead>Statut prévu</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ctx === null ? (
              // Lignes fantômes muettes (l'annonce est au-dessus), à la hauteur des vraies :
              // celles-ci portent des contrôles de 28 px (décision, poste, statut).
              Array.from({ length: LIGNES_CHARGEMENT }, (_, ligne) => (
                <TableRow key={ligne} aria-hidden className="hover:bg-transparent">
                  {Array.from({ length: columnCount }, (_, colonne) => (
                    <TableCell
                      key={colonne}
                      className={colonne === 1 + refColumns.length ? SPLIT_CLASS : undefined}
                    >
                      <SkeletonLine hauteur="h-7" barre="h-4 w-full max-w-32" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <>
                {/* Added lines come first: a new mandate is created at the top of the
                    table, where it stays in sight while it is being filled in. */}
                {visibleAdditions.map((addition) => (
                  <AdditionRowLine
                    key={addition.key}
                    addition={addition}
                    state={additionState(addition)}
                    duplicate={
                      !!addition.member_id && (memberIdUses.get(addition.member_id) ?? 0) > 1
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
                    nextYear={ctx.next_year}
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
                  <TableRow className="hover:bg-transparent">
                    <TableCell
                      colSpan={columnCount}
                      className="py-6 text-center whitespace-normal text-muted-foreground"
                    >
                      {totalCount === 0
                        ? `Aucun mandat sur l'année ${ctx.current_year}. Utilisez « Ajouter un futur mandat » pour créer les mandats ${ctx.next_year}.`
                        : "Aucune ligne ne correspond aux filtres."}
                    </TableCell>
                  </TableRow>
                ) : null}
              </>
            )}
          </TableBody>
        </Table>
      </div>
    </SectionCard>
  );

  return (
    <PageContainer>
      <PageHeader
        titre="Utilitaire de passation"
        description={
          ctx ? (
            `Mandat actuel ${ctx.current_year}, préparation du mandat ${ctx.next_year}. ` +
            `Les statuts prévus seront appliqués le ${formaterDate(ctx.apply_on)}.`
          ) : contextQuery.isLoading ? (
            <DescriptionEnChargement />
          ) : (
            "Préparation des mandats de l'année suivante."
          )
        }
        actions={
          <>
            <Button variant="outline" onClick={() => setConfirmQuit(true)}>
              Quitter
            </Button>
            <Button variant="destructive" onClick={() => setConfirmCancel(true)}>
              Annuler
            </Button>
            <Button onClick={openSummary} disabled={previewMutation.isPending || !initialized}>
              {previewMutation.isPending ? "Validation…" : "Enregistrer"}
            </Button>
          </>
        }
      />

      {/* Échec d'autosauvegarde et conflit d'écriture : rendus par l'utilitaire de brouillon. */}
      {draft.banners}

      <QueryBoundary
        requete={contextQuery}
        squelette={contextQuery.isLoading ? carte() : undefined}
      >
        {() => carte()}
      </QueryBoundary>

      <p className="text-center text-xs text-muted-foreground opacity-60">
        Le statut d'une personne qui quitte la structure est automatiquement mis à « alumni » si
        la personne a déjà occupé un poste au conseil d'administration, à « désactivé » sinon.
        Votre propre départ est proposé en « alumni » : vous désactiver se choisit.
      </p>

      {draft.resumePrompt && ctx ? (
        <HandoverResumeDialog
          draft={draft.resumePrompt}
          nextYear={ctx.next_year}
          // L'échec d'une purge automatique (reçu périmé) : celui d'un clic, le dialogue l'affiche.
          erreur={draft.restart.error}
          onReprendre={() => draft.resume(draft.resumePrompt as HandoverDraft)}
          onRepartir={() => draft.restart.mutateAsync()}
          onQuitter={() => navigate("/mandate")}
        />
      ) : null}

      {plan ? (
        <HandoverSummaryDialog
          plan={plan}
          onConfirm={() => commitMutation.mutateAsync(buildPlanRequest())}
          onCancel={() => {
            setPlan(null);
            commitMutation.reset();
          }}
        />
      ) : null}

      {committed && ctx ? (
        <HandoverDoneDialog
          nextYear={ctx.next_year}
          applyOn={ctx.apply_on}
          onClose={() => navigate("/mandate")}
        />
      ) : null}

      <ConfirmDialog
        ouvert={confirmQuit}
        onOuvertChange={(ouvert) => {
          if (ouvert) return;
          setConfirmQuit(false);
          draft.quit.reset();
        }}
        titre="Quitter l'utilitaire de passation"
        description="Le brouillon est enregistré avant de quitter : vous pourrez reprendre la préparation au même point en rouvrant l'utilitaire."
        libelleConfirmer="Quitter"
        destructif={false}
        // L'écriture du brouillon, puis la sortie (dans `quit`) ; un échec reste dans le dialogue.
        onConfirmer={() => draft.quit.mutateAsync()}
      />

      <ConfirmDialog
        ouvert={confirmCancel}
        onOuvertChange={(ouvert) => {
          if (!ouvert) setConfirmCancel(false);
        }}
        titre="Annuler la préparation"
        description="Le brouillon de préparation sera définitivement supprimé et aucun changement ne sera enregistré. Les mandats et statuts existants ne sont pas affectés."
        libelleConfirmer="Annuler la préparation"
        onConfirmer={async () => {
          await draft.restart.mutateAsync();
          navigate("/mandate");
        }}
      />
    </PageContainer>
  );
}
