import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { usePositions } from "../../hooks/usePositions";
import { positionsApi } from "../../api/positions";
import { Button } from "../../components/Button";
import { BoardBadge } from "../../components/StatusBadge";
import { RowActions } from "../../components/RowActions";
import { ErrorBanner } from "../../components/ErrorBanner";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ListControls } from "../../components/ListControls";
import { ColumnPicker } from "../../components/ColumnPicker";
import { Pagination } from "../../components/Pagination";
import { useColumnPrefs } from "../../hooks/useColumnPrefs";
import { usePagination } from "../../hooks/usePagination";
import { useAuth } from "../../auth/AuthContext";
import { usePoles } from "../../hooks/usePoles";
import { toSnakeCode } from "../../utils/slug";
import { formatDateTime } from "../../utils/date";
import { positionCategoryLabel } from "../../types/api";
import type { Position } from "../../types/api";
import { PositionFormModal } from "./PositionFormModal";
import type { PositionFormValues } from "./PositionFormModal";

/** Optional columns next to the always-present "Nom". `blankHeader` keeps a column's
 * header cell empty (the badge/action columns read better without a title). */
interface PositionColumn {
  key: string;
  label: string;
  blankHeader?: boolean;
  headerAriaLabel?: string;
}

const POSITION_COLUMNS: PositionColumn[] = [
  { key: "pole", label: "Pôle" },
  { key: "category", label: "Catégorie" },
  { key: "is_board", label: "Tag CA", blankHeader: true, headerAriaLabel: "Conseil d'administration" },
  { key: "groups", label: "Groupes obligatoires" },
  { key: "actions", label: "Actions", blankHeader: true, headerAriaLabel: "Actions" },
  { key: "created_at", label: "Date de création" },
  { key: "updated_at", label: "Date de modification" },
];

const ALL_KEYS = POSITION_COLUMNS.map((c) => c.key);
const COLUMN_BY_KEY = new Map(POSITION_COLUMNS.map((c) => [c.key, c]));
const DEFAULT_VISIBLE = ["pole", "category", "is_board", "groups", "actions"];

export function PositionsSection() {
  const positionsQuery = usePositions();
  const polesQuery = usePoles();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.settings.manage");

  const [poleFilter, setPoleFilter] = useState("");
  const { pageSize, setPageSize, offset, setOffset, resetOffset } = usePagination(25);
  const { prefs, toggle, reorder } = useColumnPrefs("position-columns", ALL_KEYS, DEFAULT_VISIBLE);

  // Positions carry the pole *code*; show its human label (fall back to the code).
  const poleLabel = (code: string) =>
    polesQuery.data?.items.find((p) => p.code === code)?.name ?? code;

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

  // The endpoint returns every position at once, so filtering and paging are client-side.
  const allPositions = useMemo(() => positionsQuery.data?.items ?? [], [positionsQuery.data]);
  const filtered = useMemo(
    () => (poleFilter ? allPositions.filter((p) => p.pole === poleFilter) : allPositions),
    [allPositions, poleFilter],
  );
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
        return <td key={key}>{poleLabel(p.pole)}</td>;
      case "category":
        return <td key={key}>{positionCategoryLabel(p.category)}</td>;
      case "is_board":
        return (
          <td key={key}>
            <BoardBadge isBoard={p.is_board} />
          </td>
        );
      case "groups":
        return (
          <td key={key}>
            <div className="chip-list">
              {p.groups.length === 0 ? (
                <span className="text-muted">—</span>
              ) : (
                p.groups.map((code) => (
                  <span className="chip" key={code}>
                    {code}
                  </span>
                ))
              )}
            </div>
          </td>
        );
      case "created_at":
        return <td key={key}>{formatDateTime(p.created_at)}</td>;
      case "updated_at":
        return <td key={key}>{formatDateTime(p.updated_at)}</td>;
      case "actions":
        return (
          <RowActions key={key}>
            <Button
              size="sm"
              variant="danger"
              disabled={p.is_system}
              title={p.is_system ? "Poste critique : suppression bloquée" : undefined}
              onClick={() => setToDelete(p)}
            >
              Supprimer
            </Button>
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
        <PermissionGate permission="eticmembers.settings.manage">
          <Button variant="primary" onClick={() => setShowCreate(true)}>
            + Ajouter un poste
          </Button>
        </PermissionGate>
      </div>

      {updateMutation.isError ? <ErrorBanner error={updateMutation.error} /> : null}
      {deleteMutation.isError ? <ErrorBanner error={deleteMutation.error} /> : null}

      <QueryBoundary query={positionsQuery} empty="Aucun poste défini.">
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
                  <select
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
              <div className="empty-state">Aucun poste pour ces critères.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Nom</th>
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
                          {p.name}
                          {p.is_system ? (
                            <span
                              className="critique-star"
                              aria-label="critique"
                              title="Poste critique"
                            >
                              {" "}
                              *
                            </span>
                          ) : null}
                        </td>
                        {visibleKeys.map((key) => renderCell(key, p))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {filtered.some((p) => p.is_system) ? (
              <p className="help-text" style={{ padding: "0 18px 14px" }}>
                <span className="critique-star">*</span> poste critique : protégé contre la
                suppression
              </p>
            ) : null}

            <div className="card-controls">
              <Pagination
                total={filtered.length}
                limit={pageSize}
                offset={offset}
                onOffsetChange={setOffset}
              />
            </div>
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
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.code)}
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </>
  );
}
