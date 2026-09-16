import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePositions } from "../../hooks/usePositions";
import { positionsApi } from "../../api/positions";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { PlusIcon } from "../../components/Icons";
import { BoardBadge, CriticalLock } from "../../components/StatusBadge";
import { RowActions } from "../../components/RowActions";
import { ErrorBanner } from "../../components/ErrorBanner";
import { QueryBoundary } from "../../components/QueryBoundary";
import { EmptyState } from "../../components/EmptyState";
import { PermissionGate } from "../../components/PermissionGate";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ListControls } from "../../components/ListControls";
import { ColumnPicker } from "../../components/ColumnPicker";
import { SortableHeader } from "../../components/SortableHeader";
import type { SortState } from "../../components/SortableHeader";
import { Pagination } from "../../components/Pagination";
import { useColumnPrefs } from "../../hooks/useColumnPrefs";
import { usePagination } from "../../hooks/usePagination";
import { useAuth } from "../../auth/AuthContext";
import { usePoles } from "../../hooks/usePoles";
import { useGroups } from "../../hooks/useGroups";
import { toSnakeCode } from "../../utils/slug";
import { formatDateTime } from "../../utils/date";
import { positionCategoryLabel } from "../../types/api";
import type { Position } from "../../types/api";
import { PositionFormModal } from "./PositionFormModal";
import type { PositionFormValues } from "./PositionFormModal";

/** Columns the table can sort on. The badge/aggregate/action columns are excluded:
 * their headers are blank or hold a list, so there is nothing sensible to order by. */
type PositionSortKey = "name" | "pole" | "category" | "created_at" | "updated_at";

/** Optional columns next to the always-present "Nom". `blankHeader` keeps a column's
 * header cell empty (the badge/action columns read better without a title). */
interface PositionColumn {
  key: string;
  label: string;
  blankHeader?: boolean;
  headerAriaLabel?: string;
  sortKey?: PositionSortKey;
}

const POSITION_COLUMNS: PositionColumn[] = [
  { key: "pole", label: "Pôle", sortKey: "pole" },
  { key: "category", label: "Catégorie", sortKey: "category" },
  { key: "is_board", label: "Tag CA", blankHeader: true, headerAriaLabel: "Conseil d'administration" },
  { key: "groups", label: "Groupes obligatoires" },
  { key: "actions", label: "Actions", blankHeader: true, headerAriaLabel: "Actions" },
  { key: "created_at", label: "Date de création", sortKey: "created_at" },
  { key: "updated_at", label: "Date de modification", sortKey: "updated_at" },
];

const ALL_KEYS = POSITION_COLUMNS.map((c) => c.key);
const COLUMN_BY_KEY = new Map(POSITION_COLUMNS.map((c) => [c.key, c]));
const DEFAULT_VISIBLE = ["pole", "category", "is_board", "groups", "actions"];

export function PositionsSection() {
  const positionsQuery = usePositions();
  const polesQuery = usePoles();
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.org.manage");

  const [poleFilter, setPoleFilter] = useState("");
  const [sort, setSort] = useState<SortState<PositionSortKey>>({ by: "name", dir: "asc" });
  const { pageSize, setPageSize, offset, setOffset, resetOffset } = usePagination(25);
  const { prefs, toggle, reorder } = useColumnPrefs("position-columns", ALL_KEYS, DEFAULT_VISIBLE);

  function sortBy(key: PositionSortKey) {
    setSort((prev) =>
      prev.by === key
        ? { by: key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { by: key, dir: "asc" },
    );
    resetOffset();
  }

  // Positions carry the pole *code*; show its human label (fall back to the code).
  const poleNameByCode = useMemo(
    () => new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name])),
    [polesQuery.data],
  );
  const poleLabel = (code: string) => poleNameByCode.get(code) ?? code;
  // Same for the mandatory groups: the position carries codes, the chips show names.
  const groupNameByCode = useMemo(
    () => new Map((groupsQuery.data?.items ?? []).map((g) => [g.code, g.name])),
    [groupsQuery.data],
  );

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Position | null>(null);
  const [toDelete, setToDelete] = useState<Position | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["positions"] });

  const createMutation = useMutation({
    mutationFn: (values: PositionFormValues) =>
      positionsApi.create({
        code: toSnakeCode(values.name),
        name: values.name,
        description: values.description || null,
        category: values.category,
        pole: values.pole,
        groups: values.groups,
      }),
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: PositionFormValues) =>
      positionsApi.update(editing!.code, {
        name: values.name,
        description: values.description || null,
        category: values.category,
        pole: values.pole,
        groups: values.groups,
      }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (code: string) => positionsApi.remove(code),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

  // The endpoint returns every position at once, so filtering, sorting and paging are
  // all client-side — same list controls as the members table, fed from an in-memory slice.
  const allPositions = useMemo(() => positionsQuery.data?.items ?? [], [positionsQuery.data]);
  const filtered = useMemo(() => {
    const base = poleFilter ? allPositions.filter((p) => p.pole === poleFilter) : allPositions;
    const factor = sort.dir === "asc" ? 1 : -1;
    const isDate = sort.by === "created_at" || sort.by === "updated_at";
    // Compare the *displayed* values: pole and category render as human labels.
    const valueOf = (p: Position): string => {
      switch (sort.by) {
        case "name":
          return p.name;
        case "pole":
          return poleNameByCode.get(p.pole) ?? p.pole;
        case "category":
          return positionCategoryLabel(p.category);
        case "created_at":
          return p.created_at;
        case "updated_at":
          return p.updated_at;
      }
    };
    return [...base].sort((a, b) => {
      const va = valueOf(a);
      const vb = valueOf(b);
      // ISO timestamps order correctly as plain strings; labels need the fr collator.
      const cmp = isDate ? (va < vb ? -1 : va > vb ? 1 : 0) : va.localeCompare(vb, "fr");
      return factor * cmp;
    });
  }, [allPositions, poleFilter, sort, poleNameByCode]);
  const pagePositions = filtered.slice(offset, offset + pageSize);

  // The actions column exists only for managers: hiding its label removes it from the
  // picker too (ColumnPicker skips keys with no label).
  const labelOf = (key: string) => {
    if (key === "actions" && !canManage) return undefined;
    return COLUMN_BY_KEY.get(key)?.label;
  };
  const visibleKeys = prefs.order.filter(
    (key) => prefs.visible.includes(key) && labelOf(key) !== undefined,
  );

  function renderCell(key: string, p: Position): ReactNode {
    switch (key) {
      case "pole":
        return (
          <td key={key} data-label="Pôle">
            {poleLabel(p.pole)}
          </td>
        );
      case "category":
        return (
          <td key={key} data-label="Catégorie">
            {positionCategoryLabel(p.category)}
          </td>
        );
      case "is_board":
        // Only board positions are tagged: a grey « CA » on every other row read as noise.
        return <td key={key}>{p.is_board ? <BoardBadge isBoard /> : null}</td>;
      case "groups":
        return (
          <td key={key} data-label="Groupes obligatoires">
            <div className="chip-list">
              {p.groups.length === 0 ? (
                <span className="text-muted">—</span>
              ) : (
                p.groups.map((code) => (
                  <span className="chip" key={code} title={code}>
                    {groupNameByCode.get(code) ?? code}
                  </span>
                ))
              )}
            </div>
          </td>
        );
      case "created_at":
        return (
          <td key={key} data-label="Créé le">
            {formatDateTime(p.created_at)}
          </td>
        );
      case "updated_at":
        return (
          <td key={key} data-label="Modifié le">
            {formatDateTime(p.updated_at)}
          </td>
        );
      case "actions":
        return (
          <RowActions key={key}>
            <DeleteButton
              label="ce poste"
              disabled={p.is_critical}
              lockedReason={
                p.is_critical
                  ? "Poste critique : retirez ses groupes critiques pour le supprimer"
                  : undefined
              }
              onClick={() => setToDelete(p)}
            />
          </RowActions>
        );
      default:
        return null;
    }
  }

  return (
    <>
      <div className="card-header">
        <h2>Postes</h2>
        <PermissionGate permission="eticmembers.org.manage">
          <Button className="btn-icon" variant="primary" onClick={() => setShowCreate(true)}>
            <PlusIcon />
            Ajouter un poste
          </Button>
        </PermissionGate>
      </div>

      {updateMutation.isError ? <ErrorBanner error={updateMutation.error} /> : null}

      <QueryBoundary query={positionsQuery} empty={
          <EmptyState
            title="Aucun poste défini."
            action={
              <PermissionGate permission="eticmembers.org.manage">
                <Button className="btn-icon" onClick={() => setShowCreate(true)}>
                  <PlusIcon />
                  Ajouter un poste
                </Button>
              </PermissionGate>
            }
          />
        }
      >
        {() => (
          <>
            <div className="card-controls">
              <ListControls
                total={filtered.length}
                offset={offset}
                count={pagePositions.length}
                pageSize={pageSize}
                onPageSizeChange={setPageSize}
                filters={
                  <>
                    <label className="sr-only" htmlFor="positions-pole">
                      Filtrer par pôle
                    </label>
                    <select
                      id="positions-pole"
                      name="pole-filter"
                      value={poleFilter}
                      onChange={(e) => {
                        setPoleFilter(e.target.value);
                        resetOffset();
                      }}
                    >
                      <option value="">Tous les pôles</option>
                      {(polesQuery.data?.items ?? []).map((pole) => (
                        <option key={pole.id} value={pole.code}>
                          {pole.name}
                        </option>
                      ))}
                    </select>
                  </>
                }
              >
                <ColumnPicker
                  order={prefs.order}
                  visible={prefs.visible}
                  labelOf={labelOf}
                  onToggle={toggle}
                  onReorder={reorder}
                />
              </ListControls>
            </div>

            {filtered.length === 0 ? (
              <EmptyState title="Aucun poste pour ces critères." />
            ) : (
              <div className="table-wrap">
                <table className="table-cards">
                  <thead>
                    <tr>
                      <SortableHeader label="Nom" sortKey="name" sort={sort} onSort={sortBy} />
                      {visibleKeys.map((key) => {
                        const col = COLUMN_BY_KEY.get(key)!;
                        if (col.blankHeader) {
                          return (
                            <th
                              key={key}
                              className={key === "actions" ? "col-actions" : undefined}
                              aria-label={col.headerAriaLabel}
                            />
                          );
                        }
                        if (col.sortKey) {
                          return (
                            <SortableHeader
                              key={key}
                              label={col.label}
                              sortKey={col.sortKey}
                              sort={sort}
                              onSort={sortBy}
                            />
                          );
                        }
                        return <th key={key}>{col.label}</th>;
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {pagePositions.map((p) => (
                      <tr
                        key={p.id}
                        className={canManage ? "clickable-row" : undefined}
                        onClick={canManage ? () => setEditing(p) : undefined}
                      >
                        <td>
                          {p.name}{" "}
                          {p.is_critical ? (
                            <CriticalLock title="Poste critique : il accorde un groupe critique, et reste protégé contre la suppression tant que c'est le cas" />
                          ) : null}
                        </td>
                        {visibleKeys.map((key) => renderCell(key, p))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {filtered.length > pageSize ? (
              <div className="card-controls">
                <Pagination
                  total={filtered.length}
                  limit={pageSize}
                  offset={offset}
                  onOffsetChange={setOffset}
                />
              </div>
            ) : null}
          </>
        )}
      </QueryBoundary>

      {showCreate ? (
        <PositionFormModal
          mode="create"
          busy={createMutation.isPending}
          error={createMutation.error}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutate(values)}
        />
      ) : null}

      {editing ? (
        <PositionFormModal
          mode="edit"
          busy={updateMutation.isPending}
          error={updateMutation.error}
          initial={{
            name: editing.name,
            category: editing.category,
            pole: editing.pole,
            description: editing.description ?? "",
            groups: editing.groups,
          }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutate(values)}
        />
      ) : null}

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer le poste"
          message={`Supprimer le poste « ${toDelete.name} » ?`}
          confirmLabel="Supprimer"
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.code)}
          onCancel={() => {
            setToDelete(null);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </>
  );
}
