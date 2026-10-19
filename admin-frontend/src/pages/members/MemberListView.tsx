import { useEffect, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthContext";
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
import { useRowSelection } from "../../hooks/useRowSelection";
import { useColumnPrefs } from "../../hooks/useColumnPrefs";
import { usePersistedState } from "../../hooks/usePersistedState";
import { ColumnPicker } from "../../components/ColumnPicker";
import { SortableHeader } from "../../components/SortableHeader";
import { NO_AUTOFILL } from "../../utils/noAutofill";
import { PermissionGate } from "../../components/PermissionGate";
import { PlusIcon, TrashIcon } from "../../components/Icons";
import { BulkActionBar } from "../../components/BulkActionBar";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { RowCheckbox } from "../../components/RowCheckbox";
import { SelectAllCheckbox } from "../../components/SelectAllCheckbox";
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
    // Trié côté serveur comme les autres : le poste de l'année de mandat en cours, par ordre
    // alphabétique. Les membres sans poste ferment la liste dans les deux sens (services/members).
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
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const navigate = useNavigate();
  const { me, hasPermission } = useAuth();
  // Bulk actions are all "manage" ones: a read-only viewer gets no checkbox column at all.
  const canManage = hasPermission("eticmembers.members.manage");
  const { count, isSelected, toggle, setPageSelection, clear, selectionState, filterSelected } =
    useRowSelection<Member>((m) => m.id);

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
  const { prefs, toggle: toggleColumn, reorder } = useColumnPrefs(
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

  // Selection is scoped to the rows on screen (server-side paging): any change of filter, sort
  // or page makes it stale, so drop it.
  useEffect(() => {
    clear();
  }, [clear, accountType, debouncedSearch, status, group, sort, offset, pageSize]);

  const noun = isFunctional ? "compte" : "membre";
  const nouns = (n: number) => `${noun}${n > 1 ? "s" : ""}`;

  /** Why a row cannot be picked for deletion — mirrors the server's refusals, which stay the
   * authority (a member holding the critical permission without `*` is not flagged here). */
  function selectionBlocker(m: Member): string | null {
    if (m.id === me?.member_id) {
      return "Votre propre compte ne peut pas faire partie d'une suppression groupée.";
    }
    if (m.is_superadmin && !hasPermission("eticmembers.critical.manage")) {
      return "Supprimer un superadministrateur requiert la permission critique.";
    }
    return null;
  }

  const pageItems = membersQuery.data?.items ?? [];
  const selectable = pageItems.filter((m) => selectionBlocker(m) === null);
  const selectedMembers = filterSelected(pageItems);
  const { allSelected, someSelected } = selectionState(selectable);

  const bulkDeleteMutation = useMutation({
    mutationFn: (ids: string[]) => membersApi.bulkRemove(ids),
    onSuccess: (_result, ids) => {
      setConfirmBulkDelete(false);
      clear();
      // The whole page is gone: step back rather than land on an empty page past the end.
      if (offset > 0 && ids.length >= pageItems.length) setOffset(Math.max(0, offset - pageSize));
      queryClient.invalidateQueries({ queryKey: ["members"] });
    },
  });

  function closeBulkDelete() {
    setConfirmBulkDelete(false);
    bulkDeleteMutation.reset();
  }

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
            onToggle={toggleColumn}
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
                    {canManage ? (
                      <th className="col-checkbox">
                        <SelectAllCheckbox
                          checked={allSelected}
                          indeterminate={someSelected && !allSelected}
                          disabled={selectable.length === 0}
                          onChange={(checked) => setPageSelection(selectable, checked)}
                          ariaLabel={`Sélectionner tous les ${noun}s de la page`}
                        />
                      </th>
                    ) : null}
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
                  {data.items.map((m) => {
                    const selected = isSelected(m);
                    const blocker = selectionBlocker(m);
                    return (
                    <tr
                      key={m.id}
                      className={`clickable-row${selected ? " is-selected" : ""}`}
                      onClick={(e) => openMember(e, m.id)}
                    >
                      {canManage ? (
                        <td className="col-checkbox">
                          <RowCheckbox
                            checked={selected}
                            onToggle={(extend) => toggle(m, extend ? selectable : undefined)}
                            label={`Sélectionner ${memberDisplayName(m)}`}
                            disabled={blocker !== null}
                            disabledReason={blocker ?? undefined}
                          />
                        </td>
                      ) : null}
                      <td>
                        {memberDisplayName(m)} {m.is_superadmin ? <SuperadminBadge /> : null}
                      </td>
                      {activeColumns.map((c) => (
                        <td key={c.key}>
                          {c.render(m)}
                        </td>
                      ))}
                    </tr>
                    );
                  })}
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

      {canManage ? (
        <BulkActionBar
          count={count}
          onClear={clear}
          label={`${nouns(count)} sélectionné${count > 1 ? "s" : ""}`}
        >
          <Button
            className="btn-icon"
            variant="danger"
            size="sm"
            disabled={bulkDeleteMutation.isPending}
            onClick={() => setConfirmBulkDelete(true)}
          >
            <TrashIcon size={14} />
            Supprimer la sélection
          </Button>
        </BulkActionBar>
      ) : null}

      {confirmBulkDelete && selectedMembers.length === 1 ? (
        <ConfirmDialog
          title={`Supprimer le ${noun}`}
          message={
            <>
              Supprimer définitivement <strong>{memberDisplayName(selectedMembers[0])}</strong> ?
              <br />
              Cette action est irréversible : ce compte et son historique (mandats, groupes, codes
              de connexion) seront supprimés de la base de données.
            </>
          }
          confirmLabel="Supprimer"
          error={bulkDeleteMutation.error}
          busy={bulkDeleteMutation.isPending}
          onConfirm={() => bulkDeleteMutation.mutate([selectedMembers[0].id])}
          onCancel={closeBulkDelete}
        />
      ) : null}

      {/* Several at once: the strongest gate in the app. The dialog never states how many
          accounts are selected — the user must type that number from what they selected (the
          bar, the list below), so a mis-click on « Tout sélectionner » cannot go through on
          reflex. */}
      {confirmBulkDelete && selectedMembers.length > 1 ? (
        <ConfirmDialog
          title={`Supprimer plusieurs ${noun}s`}
          message={
            <>
              Supprimer définitivement les {noun}s suivants ?<br />
              Cette action est irréversible : ces comptes et leur historique (mandats, groupes,
              codes de connexion) seront supprimés de la base de données.
            </>
          }
          details={
            <ul className="confirm-item-list" aria-label={`${noun}s à supprimer`}>
              {selectedMembers.map((m) => (
                <li key={m.id}>{memberDisplayName(m)}</li>
              ))}
            </ul>
          }
          typedConfirmation={{
            expected: String(selectedMembers.length),
            label: `Pour confirmer, saisissez en chiffres le nombre de ${noun}s à supprimer`,
            mismatchMessage: `Ce n'est pas le nombre de ${noun}s sélectionnés.`,
            numeric: true,
          }}
          confirmLabel="Supprimer définitivement"
          error={bulkDeleteMutation.error}
          busy={bulkDeleteMutation.isPending}
          onConfirm={() => bulkDeleteMutation.mutate(selectedMembers.map((m) => m.id))}
          onCancel={closeBulkDelete}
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
