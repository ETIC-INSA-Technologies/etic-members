import { useEffect, useMemo, useState } from "react";
import type { MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCurrentOfficers, useMandatesByYear, useMandateYears } from "../../hooks/useMandate";
import { usePoles } from "../../hooks/usePoles";
import { usePositions } from "../../hooks/usePositions";
import { useGroups } from "../../hooks/useGroups";
import { mandateApi } from "../../api/mandate";
import { BoardBadge } from "../../components/StatusBadge";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { PlusIcon } from "../../components/Icons";
import { DetailItem } from "../../components/DetailItem";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { RowActions } from "../../components/RowActions";
import { ListControls } from "../../components/ListControls";
import { Pagination } from "../../components/Pagination";
import { usePagination } from "../../hooks/usePagination";
import { SortableHeader } from "../../components/SortableHeader";
import type { SortState } from "../../components/SortableHeader";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { MandateFormModal } from "./MandateFormModal";
import type { MandateFormValues } from "./MandateFormModal";
import { getCurrentMandateYear } from "../../utils/mandateYear";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import { personDisplayName } from "../../utils/memberName";
import type { MandateListItem, Officer } from "../../types/api";
import { SkeletonTable } from "../../components/Skeleton";
import { ErrorBanner } from "../../components/ErrorBanner";

export function MandatePage() {
  return (
    <RequirePermission anyOf={["eticmembers.org.read"]}>
      <MandatePageContent />
    </RequirePermission>
  );
}

function OfficerCard({ title, officer }: { title: string; officer: Officer | null }) {
  return (
    <DetailItem label={title}>
      {officer ? (
        <Link to={`/members/${officer.member_id}`}>{personDisplayName(officer)}</Link>
      ) : (
        <span className="text-muted">Non défini</span>
      )}
    </DetailItem>
  );
}

/**
 * Short introduction shown before entering the handover utility: states which mandate
 * year is current and which one is about to be prepared, and asks to proceed.
 */
function HandoverIntroDialog({
  currentYear,
  onConfirm,
  onCancel,
}: {
  currentYear: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const nextYear = `${Number(currentYear.split("-")[0]) + 1}-${Number(currentYear.split("-")[1]) + 1}`;
  return (
    <ConfirmDialog
      title="Utilitaire de passation"
      danger={false}
      confirmLabel="Poursuivre"
      message={
        <>
          Cet utilitaire permet de préparer la passation en indiquant pour chaque membre s'il 
          reste dans la structure et le poste qu'il occupera. 
          <br />
          Il est possible de revenir en arrière pour corriger les informations avant de confirmer
          la passation.
          <br />
          Rien n'est enregistré avant la confirmation finale.
          <br />
          <br />
          Année de mandat actuelle : <strong>{currentYear}</strong>
          <br />
          Année de mandat à préparer : <strong>{nextYear}</strong>
        </>
      }
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/** Columns the mandates table can sort on. "Actions" holds buttons, not data. */
type MandateSortKey = "name" | "position" | "pole";

function MandatePageContent() {
  const officersQuery = useCurrentOfficers();
  const mandateYearsQuery = useMandateYears();
  const polesQuery = usePoles();
  const positionsQuery = usePositions();
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.org.manage");
  // The handover utility creates mandates AND schedules member status changes, so it is
  // gated on both domain permissions (mirrors the backend guard).
  const canHandover = canManage && hasPermission("eticmembers.members.manage");
  const [showHandoverIntro, setShowHandoverIntro] = useState(false);

  // Mandates store the pole *code*; show its human label (fall back to the code).
  const poleNameByCode = useMemo(
    () => new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name])),
    [polesQuery.data],
  );
  const poleLabel = (code: string) => poleNameByCode.get(code) ?? code;

  // Un mandat n'a pas de groupes en propre : il hérite de ceux du poste occupé. On joint donc
  // la ligne à son poste (par `position_id`) pour connaître les groupes qu'elle accorde.
  const groupCodesByPositionId = useMemo(
    () => new Map((positionsQuery.data?.items ?? []).map((p) => [p.id, p.groups])),
    [positionsQuery.data],
  );

  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const [sort, setSort] = useState<SortState<MandateSortKey>>({ by: "name", dir: "asc" });
  // "" = tous les groupes ; sinon le code d'un groupe accordé par le poste du mandat.
  const [group, setGroup] = useState("");
  const { pageSize, setPageSize, offset, setOffset, resetOffset } = usePagination(25);

  function sortBy(key: MandateSortKey) {
    setSort((prev) =>
      prev.by === key
        ? { by: key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { by: key, dir: "asc" },
    );
    resetOffset();
  }

  function changeYear(year: string) {
    setSelectedYear(year);
    resetOffset();
  }

  function changeGroup(code: string) {
    setGroup(code);
    resetOffset();
  }

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<MandateListItem | null>(null);
  const [deleting, setDeleting] = useState<MandateListItem | null>(null);

  // Default the selector to the most recent year with data, else the current mandate
  // year (computed server-side from the mandate changeover date).
  useEffect(() => {
    if (selectedYear !== null) return;
    const data = mandateYearsQuery.data;
    if (!data) return;
    setSelectedYear(data.items[0] ?? data.current ?? getCurrentMandateYear());
  }, [mandateYearsQuery.data, selectedYear]);

  const mandatesQuery = useMandatesByYear(selectedYear);

  // One year's mandates arrive in a single response, so filtering, sorting and paging are all
  // client-side. Sorting compares the *displayed* values: the name column shows the holder's
  // label (hence the same helper as the rows), the pole column its human label.
  const sortedMandates = useMemo(() => {
    const base = (mandatesQuery.data?.items ?? []).filter(
      (m) => !group || (groupCodesByPositionId.get(m.position_id) ?? []).includes(group),
    );
    const valueOf = (m: MandateListItem): string => {
      switch (sort.by) {
        case "name":
          return personDisplayName(m);
        case "position":
          return m.position;
        case "pole":
          return poleNameByCode.get(m.pole) ?? m.pole;
      }
    };
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...base].sort((a, b) => factor * valueOf(a).localeCompare(valueOf(b), "fr"));
  }, [mandatesQuery.data, group, groupCodesByPositionId, sort, poleNameByCode]);

  const pageMandates = sortedMandates.slice(offset, offset + pageSize);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["current-officers"] });
    queryClient.invalidateQueries({ queryKey: ["mandate-years"] });
    queryClient.invalidateQueries({ queryKey: ["mandates"] });
    queryClient.invalidateQueries({ queryKey: ["members"] });
  };

  const createMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.createMandate({
        member_id: values.member_id,
        position_id: values.position_id,
        mandate_year: values.mandate_year,
      }),
    onSuccess: (_data, values) => {
      setShowCreate(false);
      setSelectedYear(values.mandate_year);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.updateMandate(editing!.id, {
        position_id: values.position_id,
        mandate_year: values.mandate_year,
      }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => mandateApi.deleteMandate(deleting!.id),
    onSuccess: () => {
      setDeleting(null);
      invalidate();
    },
  });

  // Click a mandate row to edit it. The member name stays a real link (handled by
  // isRowActivation), so it still navigates to the member instead of editing.
  function openEdit(e: MouseEvent<HTMLTableRowElement>, m: MandateListItem) {
    if (!isRowActivation(e) || !canManage) return;
    setEditing(m);
  }

  const officers = officersQuery.data;
  const years = mandateYearsQuery.data?.items ?? [];

  return (
    <div className="page">
      <PageHeader
        title="Mandat"
        actions={
          <>
            {canHandover ? (
              <Button onClick={() => setShowHandoverIntro(true)}>Utilitaire de passation</Button>
            ) : null}
            <PermissionGate permission="eticmembers.org.manage">
              <Button className="btn-icon" variant="primary" onClick={() => setShowCreate(true)}>
                <PlusIcon />
                Ajouter un mandat
              </Button>
            </PermissionGate>
          </>
        }
      />

      <div className="card">
        <div className="card-header">
          <h2>Bureau actuel{officers?.mandate_year ? ` — ${officers.mandate_year}` : ""}</h2>
        </div>
        <QueryBoundary query={officersQuery} skeleton={<SkeletonTable rows={1} cols={3} />}>
          {(data) => (
            <div className="card-body">
              <div className="detail-grid">
                <OfficerCard title="Président" officer={data.president ?? null} />
                <OfficerCard title="Trésorier" officer={data.treasurer ?? null} />
                <OfficerCard title="Secrétaire général" officer={data.secretary_general ?? null} />
              </div>
            </div>
          )}
        </QueryBoundary>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Mandats</h2>
        </div>
        {mandateYearsQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={mandateYearsQuery.error} />
          </div>
        ) : null}
        {/* The mandates query waits for a year, itself picked once the years arrive: until
            then it is disabled — neither loading nor loaded — so the wait is stated here. */}
        <QueryBoundary
          query={mandatesQuery}
          pending={selectedYear === null && !mandateYearsQuery.isError}
        >
          {() => (
            <>
              <div className="card-controls">
                <ListControls
                  total={sortedMandates.length}
                  offset={offset}
                  count={pageMandates.length}
                  pageSize={pageSize}
                  onPageSizeChange={setPageSize}
                  filters={
                    <select
                      name="group"
                      aria-label="Filtrer par groupe"
                      value={group}
                      onChange={(e) => changeGroup(e.target.value)}
                    >
                      <option value="">Tous les groupes</option>
                      {groupsQuery.data?.items.map((g) => (
                        <option key={g.id} value={g.code}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  }
                >
                  <label className="page-size">
                    <span className="text-muted">Année de mandat</span>
                    <select
                      name="mandate-year"
                      value={selectedYear ?? ""}
                      onChange={(e) => changeYear(e.target.value)}
                      disabled={years.length === 0}
                    >
                      {years.length === 0 ? <option value="">Aucune année</option> : null}
                      {years.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </label>
                </ListControls>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <SortableHeader label="Nom" sortKey="name" sort={sort} onSort={sortBy} />
                      <SortableHeader
                        label="Poste"
                        sortKey="position"
                        sort={sort}
                        onSort={sortBy}
                      />
                      <SortableHeader label="Pôle" sortKey="pole" sort={sort} onSort={sortBy} />
                      <PermissionGate permission="eticmembers.org.manage">
                        {/* Kept in the DOM (the column must exist) but unlabelled: the bin
                            icons below speak for themselves. */}
                        <th style={{ width: 1 }}>
                          <span className="sr-only">Actions</span>
                        </th>
                      </PermissionGate>
                    </tr>
                  </thead>
                  <tbody>
                    {pageMandates.map((m) => (
                      <tr
                        key={m.id}
                        className={canManage ? "clickable-row" : undefined}
                        onClick={(e) => openEdit(e, m)}
                      >
                        <td>
                          <Link to={`/members/${m.member_id}`}>{personDisplayName(m)}</Link>
                        </td>
                        <td>
                          <span className="inline-flex">
                            {m.position}
                            {m.is_board ? <BoardBadge isBoard /> : null}
                          </span>
                        </td>
                        <td>{poleLabel(m.pole)}</td>
                        <PermissionGate permission="eticmembers.org.manage">
                          <RowActions>
                            <DeleteButton label="ce mandat" onClick={() => setDeleting(m)} />
                          </RowActions>
                        </PermissionGate>
                      </tr>
                    ))}
                    {sortedMandates.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="text-muted">
                          {group
                            ? "Aucun mandat n'accorde ce groupe pour cette année de mandat."
                            : "Aucun mandat pour cette année de mandat."}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              <div className="card-controls">
                <Pagination
                  total={sortedMandates.length}
                  limit={pageSize}
                  offset={offset}
                  onOffsetChange={setOffset}
                />
              </div>
            </>
          )}
        </QueryBoundary>
      </div>

      {showCreate ? (
        <MandateFormModal
          mode="create"
          busy={createMutation.isPending}
          error={createMutation.error}
          initial={selectedYear ? { mandate_year: selectedYear } : undefined}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutate(values)}
        />
      ) : null}

      {editing ? (
        <MandateFormModal
          mode="edit"
          busy={updateMutation.isPending}
          error={updateMutation.error}
          lockedMemberId={editing.member_id}
          lockedMemberLabel={`${personDisplayName(editing)} (${editing.email})`}
          initial={{
            member_id: editing.member_id,
            position_id: editing.position_id,
            mandate_year: editing.mandate_year,
          }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutate(values)}
        />
      ) : null}

      {showHandoverIntro ? (
        <HandoverIntroDialog
          currentYear={mandateYearsQuery.data?.current ?? getCurrentMandateYear()}
          onConfirm={() => navigate("/mandate/handover")}
          onCancel={() => setShowHandoverIntro(false)}
        />
      ) : null}

      {deleting ? (
        <ConfirmDialog
          title="Supprimer le mandat"
          message={`Supprimer le mandat « ${deleting.position} » de ${personDisplayName(deleting)} pour ${deleting.mandate_year} ?`}
          confirmLabel="Supprimer"
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => {
            setDeleting(null);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </div>
  );
}
