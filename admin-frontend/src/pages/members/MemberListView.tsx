import { useEffect, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMembers } from "../../hooks/useMembers";
import { useGroups } from "../../hooks/useGroups";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { membersApi } from "../../api/members";
import { StatusBadge, AccountTypeBadge, BoolBadge, SuperadminBadge } from "../../components/StatusBadge";
import { memberDisplayName } from "../../utils/memberName";
import { isRowActivation } from "../../utils/rowActivation";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { Pagination } from "../../components/Pagination";
import { PaginatedListControls } from "../../components/PaginatedListControls";
import { usePagination } from "../../hooks/usePagination";
import { PermissionGate } from "../../components/PermissionGate";
import { MemberFormModal } from "./MemberFormModal";
import type { AccountType, Member, MemberStatus, SortDir } from "../../types/api";

/** Columns the user can add next to the always-present Nom / E-mail / Statut. */
interface OptionalColumn {
  key: string;
  label: string;
  render: (m: Member) => ReactNode;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" });
}

function formatDateTime(value: string | null): string {
  if (!value) return "Jamais";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Every column is optional and reorderable — only the name and the action link are fixed.
const OPTIONAL_COLUMNS: OptionalColumn[] = [
  { key: "email", label: "E-mail", render: (m) => m.email },
  { key: "status", label: "Statut", render: (m) => <StatusBadge status={m.status} /> },
  { key: "first_name", label: "Prénom", render: (m) => m.first_name || "—" },
  { key: "last_name", label: "Nom de famille", render: (m) => m.last_name || "—" },
  {
    key: "account_type",
    label: "Type de compte",
    render: (m) => <AccountTypeBadge accountType={m.account_type} />,
  },
  {
    key: "email_verified",
    label: "E-mail vérifié",
    render: (m) => <BoolBadge value={m.email_verified} trueLabel="Vérifié" falseLabel="Non vérifié" />,
  },
  { key: "phone", label: "Téléphone", render: (m) => m.phone || "—" },
  { key: "birth_date", label: "Date de naissance", render: (m) => formatDate(m.birth_date) },
  {
    key: "hubspot_id",
    label: "ID HubSpot",
    render: (m) => (m.hubspot_id ? <span className="mono">{m.hubspot_id}</span> : "—"),
  },
  {
    key: "slack_id",
    label: "ID Slack",
    render: (m) => (m.slack_id ? <span className="mono">{m.slack_id}</span> : "—"),
  },
  { key: "created_at", label: "Création du compte", render: (m) => formatDateTime(m.created_at) },
  {
    key: "last_login_at",
    label: "Dernière connexion",
    render: (m) => formatDateTime(m.last_login_at),
  },
];

const ALL_KEYS = OPTIONAL_COLUMNS.map((c) => c.key);
const COLUMN_BY_KEY = new Map(OPTIONAL_COLUMNS.map((c) => [c.key, c]));
// Shown by default: the historical E-mail / Statut plus the two account timestamps.
const DEFAULT_VISIBLE = ["email", "status", "created_at", "last_login_at"];

// Functional accounts have no person identity: their role is the primary column, so
// the name/person-specific columns are neither offered nor selectable for that tab.
const FUNCTIONAL_HIDDEN_KEYS = new Set([
  "first_name",
  "last_name",
  "phone",
  "birth_date",
  "hubspot_id",
  "slack_id",
]);

function availableKeysFor(accountType: AccountType): Set<string> {
  if (accountType === "functional") {
    return new Set(ALL_KEYS.filter((k) => !FUNCTIONAL_HIDDEN_KEYS.has(k)));
  }
  return new Set(ALL_KEYS);
}

/** Persisted layout: the full column ordering plus which of them are shown. */
interface ColumnPrefs {
  order: string[];
  visible: string[];
}

function onlyKnownKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((k): k is string => typeof k === "string" && COLUMN_BY_KEY.has(k));
}

function loadPrefs(storageKey: string): ColumnPrefs {
  const fallback: ColumnPrefs = { order: ALL_KEYS, visible: DEFAULT_VISIBLE };
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    // Legacy shape was a bare array of visible keys, with no custom ordering.
    if (Array.isArray(parsed)) {
      return { order: ALL_KEYS, visible: onlyKnownKeys(parsed) };
    }
    if (parsed && typeof parsed === "object") {
      const p = parsed as { order?: unknown; visible?: unknown };
      const cleanOrder = onlyKnownKeys(p.order);
      // Append keys missing from the stored order (e.g. a column added in a later release).
      const order = [...cleanOrder, ...ALL_KEYS.filter((k) => !cleanOrder.includes(k))];
      const visible = "visible" in p ? onlyKnownKeys(p.visible) : DEFAULT_VISIBLE;
      return { order, visible };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

/** Remember the columns and their order per account type, so each tab keeps its own layout. */
function useColumnPrefs(accountType: AccountType) {
  const storageKey = `member-columns:${accountType}`;
  const [prefs, setPrefs] = useState<ColumnPrefs>(() => loadPrefs(storageKey));

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs));
    } catch {
      /* ignore quota / private-mode errors */
    }
  }, [storageKey, prefs]);

  function toggle(key: string) {
    setPrefs((p) => ({
      ...p,
      visible: p.visible.includes(key) ? p.visible.filter((k) => k !== key) : [...p.visible, key],
    }));
  }

  /** Move ``fromKey`` so it sits where ``toKey`` currently is (drag-and-drop reorder). */
  function reorder(fromKey: string, toKey: string) {
    setPrefs((p) => {
      if (fromKey === toKey) return p;
      const order = [...p.order];
      const from = order.indexOf(fromKey);
      const to = order.indexOf(toKey);
      if (from === -1 || to === -1) return p;
      order.splice(from, 1);
      order.splice(to, 0, fromKey);
      return { ...p, order };
    });
  }

  return { prefs, toggle, reorder };
}

interface ColumnPickerProps {
  order: string[];
  visible: string[];
  onToggle: (key: string) => void;
  onReorder: (fromKey: string, toKey: string) => void;
}

/** Dropdown listing all columns: checkbox to show/hide, drag handle to reorder. */
function ColumnPicker({ order, visible, onToggle, onReorder }: ColumnPickerProps) {
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  return (
    <details className="column-picker">
      <summary className="btn">Colonnes{visible.length ? ` (${visible.length})` : ""}</summary>
      <div className="column-picker-panel">
        <p className="column-picker-hint">Glissez pour réordonner, cochez pour afficher.</p>
        {order.map((key) => {
          const col = COLUMN_BY_KEY.get(key);
          if (!col) return null;
          const classes = [
            "column-picker-item",
            dragKey === key ? "is-dragging" : "",
            overKey === key && dragKey && dragKey !== key ? "is-over" : "",
          ]
            .filter(Boolean)
            .join(" ");
          const isVisible = visible.includes(key);
          return (
            <div
              key={key}
              className={classes}
              role="checkbox"
              aria-checked={isVisible}
              tabIndex={0}
              onClick={() => onToggle(key)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  onToggle(key);
                }
              }}
              draggable
              onDragStart={(e) => {
                setDragKey(key);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (overKey !== key) setOverKey(key);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragKey) onReorder(dragKey, key);
                setDragKey(null);
                setOverKey(null);
              }}
              onDragEnd={() => {
                setDragKey(null);
                setOverKey(null);
              }}
            >
              <span className="column-picker-handle" aria-hidden="true">
                ⠿
              </span>
              <span className="column-picker-label">
                <input type="checkbox" checked={isVisible} readOnly tabIndex={-1} aria-hidden="true" />
                {col.label}
              </span>
            </div>
          );
        })}
      </div>
    </details>
  );
}

interface SortableHeaderProps {
  label: string;
  sortKey: string;
  sort: { by: string; dir: SortDir };
  onSort: (key: string) => void;
}

/** Clickable column header: sorts by ``sortKey`` and shows the active direction arrow. */
function SortableHeader({ label, sortKey, sort, onSort }: SortableHeaderProps) {
  const active = sort.by === sortKey;
  const arrow = active ? (sort.dir === "asc" ? "▲" : "▼") : "";
  return (
    <th aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className={`sort-header${active ? " is-active" : ""}`}
        onClick={() => onSort(sortKey)}
      >
        {label}
        <span className="sort-arrow" aria-hidden="true">
          {arrow}
        </span>
      </button>
    </th>
  );
}

interface MemberListViewProps {
  /** Fixed account type this view lists and creates. */
  accountType: AccountType;
  title: string;
  subtitle: string;
  createLabel: string;
}

/**
 * Shared, filterable member table. Persons and functional accounts each render
 * this with a fixed ``accountType`` so the two kinds stay in separate tabs.
 */
export function MemberListView({ accountType, title, subtitle, createLabel }: MemberListViewProps) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<MemberStatus | "">("");
  const [group, setGroup] = useState("");
  const { pageSize, setPageSize, offset, setOffset } = usePagination(25);
  const [sort, setSort] = useState<{ by: string; dir: SortDir }>({
    by: "created_at",
    dir: "desc",
  });
  const [showCreate, setShowCreate] = useState(false);
  const navigate = useNavigate();

  function openMember(e: MouseEvent<HTMLTableRowElement>, id: string) {
    if (!isRowActivation(e)) return;
    navigate(`/members/${id}`);
  }

  // Click a header: toggle direction if it's already the sort key, else sort ascending on it.
  function sortBy(key: string) {
    setSort((prev) =>
      prev.by === key
        ? { by: key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { by: key, dir: "asc" },
    );
    setOffset(0);
  }

  const debouncedSearch = useDebouncedValue(search);
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const { prefs, toggle, reorder } = useColumnPrefs(accountType);

  // A functional account has no name — its primary column is the role.
  const isFunctional = accountType === "functional";
  const primaryLabel = isFunctional ? "Rôle" : "Nom";
  const primarySortKey = isFunctional ? "role" : "name";
  const availableKeys = availableKeysFor(accountType);
  const pickerOrder = prefs.order.filter((key) => availableKeys.has(key));
  const pickerVisible = prefs.visible.filter((key) => availableKeys.has(key));

  // Render visible columns in the user's chosen order, keeping only the ones this
  // account type may display (older stored prefs may still list hidden keys).
  const activeColumns = prefs.order
    .filter((key) => prefs.visible.includes(key) && availableKeys.has(key))
    .map((key) => COLUMN_BY_KEY.get(key))
    .filter((c): c is OptionalColumn => c !== undefined);

  const membersQuery = useMembers({
    search: debouncedSearch || undefined,
    status: status || undefined,
    group: group || undefined,
    account_type: accountType,
    sort_by: sort.by,
    sort_dir: sort.dir,
    limit: pageSize,
    offset,
  });

  const createMutation = useMutation({
    mutationFn: membersApi.create,
    onSuccess: () => {
      setShowCreate(false);
      queryClient.invalidateQueries({ queryKey: ["members"] });
    },
  });

  return (
    <div className="page">
      <PageHeader
        title={title}
        subtitle={subtitle}
        actions={
          <PermissionGate permission="eticmembers.members.create">
            <Button variant="primary" onClick={() => setShowCreate(true)}>
              {createLabel}
            </Button>
          </PermissionGate>
        }
      />

      <PaginatedListControls
          data={membersQuery.data}
          offset={offset}
          pageSize={pageSize}
          onPageSizeChange={setPageSize}
          filters={
            <>
              <input
                type="search"
                autoComplete="off"
                data-lpignore="true"
                placeholder={
                  isFunctional ? "Rechercher rôle, e-mail…" : "Rechercher nom, prénom, e-mail…"
                }
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
              />
              <select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value as MemberStatus | "");
                  setOffset(0);
                }}
              >
                <option value="">Tous les statuts</option>
                <option value="active">Actif</option>
                <option value="alumni">Alumni</option>
                <option value="disabled">Désactivé</option>
              </select>
              <select
                value={group}
                onChange={(e) => {
                  setGroup(e.target.value);
                  setOffset(0);
                }}
              >
                <option value="">Tous les groupes</option>
                {groupsQuery.data?.items.map((g) => (
                  <option key={g.id} value={g.code}>
                    {g.name}
                  </option>
                ))}
              </select>
            </>
          }
        >
          <ColumnPicker
            order={pickerOrder}
            visible={pickerVisible}
            onToggle={toggle}
            onReorder={reorder}
          />
        </PaginatedListControls>

      <div className="card">
        <QueryBoundary query={membersQuery} empty="Aucun compte ne correspond à ces critères.">
          {(data) => (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <SortableHeader
                      label={primaryLabel}
                      sortKey={primarySortKey}
                      sort={sort}
                      onSort={sortBy}
                    />
                    {activeColumns.map((c) => (
                      <SortableHeader
                        key={c.key}
                        label={c.label}
                        sortKey={c.key}
                        sort={sort}
                        onSort={sortBy}
                      />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((m) => (
                    <tr key={m.id} className="clickable-row" onClick={(e) => openMember(e, m.id)}>
                      <td>
                        {memberDisplayName(m)} {m.is_superadmin ? <SuperadminBadge /> : null}
                      </td>
                      {activeColumns.map((c) => (
                        <td key={c.key}>{c.render(m)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </QueryBoundary>
      </div>

      {membersQuery.data ? (
        <Pagination
          total={membersQuery.data.total}
          limit={pageSize}
          offset={offset}
          onOffsetChange={setOffset}
        />
      ) : null}

      {showCreate ? (
        <MemberFormModal
          mode="create"
          defaultAccountType={accountType}
          busy={createMutation.isPending}
          error={createMutation.error}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutate(values)}
        />
      ) : null}
    </div>
  );
}
