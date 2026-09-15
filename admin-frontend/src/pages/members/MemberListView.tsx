import { useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMembers } from "../../hooks/useMembers";
import { useGroups } from "../../hooks/useGroups";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { membersApi } from "../../api/members";
import { StatusBadge, BoolBadge, SuperadminBadge } from "../../components/StatusBadge";
import { memberDisplayName } from "../../utils/memberName";
import { formatDate, formatDateTime } from "../../utils/date";
import { isRowActivation } from "../../utils/rowActivation";
import { formatPhoneDisplay } from "../../utils/phone";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { Pagination } from "../../components/Pagination";
import { PaginatedListControls } from "../../components/PaginatedListControls";
import { usePagination } from "../../hooks/usePagination";
import { useColumnPrefs } from "../../hooks/useColumnPrefs";
import { usePersistedState } from "../../hooks/usePersistedState";
import { ColumnPicker } from "../../components/ColumnPicker";
import { SortableHeader } from "../../components/SortableHeader";
import { NO_AUTOFILL } from "../../utils/noAutofill";
import { PermissionGate } from "../../components/PermissionGate";
import { PlusIcon } from "../../components/Icons";
import { MemberFormModal } from "./MemberFormModal";
import { GENDER_LABELS } from "../../types/api";
import type { AccountType, Member, MemberStatus, SortDir } from "../../types/api";

/** Columns the user can add next to the always-present Nom / E-mail / Statut. */
interface OptionalColumn {
  key: string;
  label: string;
  render: (m: Member) => ReactNode;
  /** Sorting is server-side: opt out when the backend has no such entry in `SORTABLE_FIELDS`. */
  sortable?: boolean;
}

// Every column is optional and reorderable — only the name and the action link are fixed.
const OPTIONAL_COLUMNS: OptionalColumn[] = [
  { key: "first_name", label: "Prénom", render: (m) => m.first_name || "—" },
  { key: "last_name", label: "Nom de famille", render: (m) => m.last_name || "—" },
  {
    key: "gender",
    label: "Civilité",
    render: (m) => (m.gender ? GENDER_LABELS[m.gender] : "—"),
  },
  { key: "email", label: "E-mail", render: (m) => m.email },
  {
    key: "current_positions",
    label: "Poste",
    // Computed from the current mandate year, so there is nothing to sort on server-side.
    sortable: false,
    render: (m) => (m.current_positions.length > 0 ? m.current_positions.join(", ") : "—"),
  },
  { key: "status", label: "Statut", render: (m) => <StatusBadge status={m.status} /> },
  {
    key: "email_verified",
    label: "E-mail vérifié",
    render: (m) => <BoolBadge value={m.email_verified} trueLabel="Vérifié" falseLabel="Non vérifié" />,
  },
  { key: "phone", label: "Téléphone", render: (m) => formatPhoneDisplay(m.phone) || "—" },
  { key: "birth_date", label: "Date de naissance", render: (m) => formatDate(m.birth_date) },
  {
    key: "hubspot_id",
    label: "ID HubSpot",
    sortable: false,
    render: (m) => (m.hubspot_id ? <span className="mono">{m.hubspot_id}</span> : "—"),
  },
  {
    key: "slack_id",
    label: "ID Slack",
    sortable: false,
    render: (m) => (m.slack_id ? <span className="mono">{m.slack_id}</span> : "—"),
  },
  { key: "created_at", label: "Création du compte", render: (m) => formatDateTime(m.created_at) },
  {
    key: "last_login_at",
    label: "Dernière connexion",
    render: (m) => formatDateTime(m.last_login_at, "Jamais"),
  },
];

const ALL_KEYS = OPTIONAL_COLUMNS.map((c) => c.key);
const COLUMN_BY_KEY = new Map(OPTIONAL_COLUMNS.map((c) => [c.key, c]));
// Shown by default: how to reach them (e-mail), what they do (poste), where they stand
// (statut) and whether the account is used (dernière connexion). Civilité and date de
// naissance, rarely filled at creation, were mostly columns of dashes: they are opt-in, like
// the external IDs. The list API carries no groups, hence no groups column.
// Members who already customised their columns keep their stored choice (useColumnPrefs).
const DEFAULT_VISIBLE = ["email", "current_positions", "status", "last_login_at"];

// Functional accounts have no person identity: their role is the primary column, so
// the name/person-specific columns are neither offered nor selectable for that tab.
const FUNCTIONAL_HIDDEN_KEYS = new Set([
  "first_name",
  "last_name",
  "gender",
  "phone",
  "birth_date",
  "current_positions",
  "hubspot_id",
  "slack_id",
]);

/** "" = tous les statuts. Garde-fou de la valeur relue du stockage, qui peut dater. */
const STATUS_FILTERS: (MemberStatus | "")[] = ["", "active", "alumni", "disabled"];

function isStatusFilter(value: unknown): value is MemberStatus | "" {
  return typeof value === "string" && (STATUS_FILTERS as string[]).includes(value);
}

function availableKeysFor(accountType: AccountType): Set<string> {
  if (accountType === "functional") {
    return new Set(ALL_KEYS.filter((k) => !FUNCTIONAL_HIDDEN_KEYS.has(k)));
  }
  return new Set(ALL_KEYS);
}

interface MemberListViewProps {
  /** Fixed account type this view lists and creates. */
  accountType: AccountType;
  title: string;
  subtitle?: string;
  createLabel: string;
  /** Extra header buttons, rendered before "Ajouter" (e.g. the CSV import on the persons tab). */
  extraActions?: ReactNode;
}

/**
 * Shared, filterable member table. Persons and functional accounts each render
 * this with a fixed ``accountType`` so the two kinds stay in separate tabs.
 */
export function MemberListView({
  accountType,
  title,
  subtitle,
  createLabel,
  extraActions,
}: MemberListViewProps) {
  const [search, setSearch] = useState("");
  // Only active members on a first visit — after that, the last chosen status wins: an admin
  // working through the alumni should not have to re-pick the filter on every page load.
  // Per account type, like the columns, since the two tabs are used for different jobs.
  const [status, setStatus] = usePersistedState<MemberStatus | "">(
    `member-status-filter:${accountType}`,
    "active",
    isStatusFilter,
  );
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
  // Per account type, so each tab keeps its own layout.
  const { prefs, toggle, reorder } = useColumnPrefs(
    `member-columns:${accountType}`,
    ALL_KEYS,
    DEFAULT_VISIBLE,
  );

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
          <PermissionGate permission="eticmembers.members.manage">
            {extraActions}
            <Button
              className="btn-icon"
              variant="primary"
              onClick={() => setShowCreate(true)}
            >
              <PlusIcon />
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
          activeFilterCount={[search.trim(), status, group].filter(Boolean).length}
          filters={
            <>
              <label className="sr-only" htmlFor="members-search">
                Rechercher
              </label>
              <input
                id="members-search"
                type="search"
                name="member-search"
                {...NO_AUTOFILL}
                placeholder={
                  isFunctional ? "Rechercher rôle, e-mail…" : "Rechercher nom, prénom, e-mail…"
                }
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
              />
              <label className="sr-only" htmlFor="members-status">
                Filtrer par statut
              </label>
              <select
                id="members-status"
                name="status-filter"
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
              <label className="sr-only" htmlFor="members-group">
                Filtrer par groupe
              </label>
              <select
                id="members-group"
                name="group-filter"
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
            labelOf={(key) => COLUMN_BY_KEY.get(key)?.label}
            onToggle={toggle}
            onReorder={reorder}
          />
        </PaginatedListControls>

      <div className="card">
        <QueryBoundary query={membersQuery} empty="Aucun compte ne correspond à ces critères.">
          {(data) => (
            <div className="table-wrap">
              <table className="table-cards">
                <thead>
                  <tr>
                    <SortableHeader
                      label={primaryLabel}
                      sortKey={primarySortKey}
                      sort={sort}
                      onSort={sortBy}
                    />
                    {activeColumns.map((c) =>
                      c.sortable === false ? (
                        <th key={c.key}>{c.label}</th>
                      ) : (
                        <SortableHeader
                          key={c.key}
                          label={c.label}
                          sortKey={c.key}
                          sort={sort}
                          onSort={sortBy}
                        />
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((m) => (
                    <tr key={m.id} className="clickable-row" onClick={(e) => openMember(e, m.id)}>
                      <td>
                        {memberDisplayName(m)} {m.is_superadmin ? <SuperadminBadge /> : null}
                      </td>
                      {activeColumns.map((c) => (
                        <td key={c.key} data-label={c.label}>
                          {c.render(m)}
                        </td>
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
