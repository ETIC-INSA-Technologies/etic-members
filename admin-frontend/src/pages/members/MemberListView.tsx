import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMembers } from "../../hooks/useMembers";
import { useGroups } from "../../hooks/useGroups";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { membersApi } from "../../api/members";
import { StatusBadge, AccountTypeBadge, BoolBadge, SuperadminBadge } from "../../components/StatusBadge";
import { memberDisplayName } from "../../utils/memberName";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { Pagination } from "../../components/Pagination";
import { PermissionGate } from "../../components/PermissionGate";
import { MemberFormModal } from "./MemberFormModal";
import type { AccountType, Member, MemberStatus } from "../../types/api";

const LIMIT = 25;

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

const OPTIONAL_COLUMNS: OptionalColumn[] = [
  { key: "first_name", label: "Prénom", render: (m) => m.first_name || "—" },
  { key: "last_name", label: "Nom de famille", render: (m) => m.last_name || "—" },
  { key: "role", label: "Rôle", render: (m) => m.role || "—" },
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
];

/** Remember the chosen columns per account type, so each tab keeps its own layout. */
function useVisibleColumns(accountType: AccountType) {
  const storageKey = `member-columns:${accountType}`;
  const [visible, setVisible] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const valid = new Set(OPTIONAL_COLUMNS.map((c) => c.key));
      return parsed.filter((k): k is string => typeof k === "string" && valid.has(k));
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(visible));
    } catch {
      /* ignore quota / private-mode errors */
    }
  }, [storageKey, visible]);

  function toggle(key: string) {
    setVisible((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  return { visible, toggle };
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
  const [offset, setOffset] = useState(0);
  const [showCreate, setShowCreate] = useState(false);

  const debouncedSearch = useDebouncedValue(search);
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const { visible, toggle } = useVisibleColumns(accountType);

  // Preserve the declared column order regardless of the order they were toggled on.
  const activeColumns = OPTIONAL_COLUMNS.filter((c) => visible.includes(c.key));

  const membersQuery = useMembers({
    search: debouncedSearch || undefined,
    status: status || undefined,
    group: group || undefined,
    account_type: accountType,
    limit: LIMIT,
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
      <div className="page-header">
        <div>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </div>
        <PermissionGate permission="members.create">
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            {createLabel}
          </button>
        </PermissionGate>
      </div>

      <div className="toolbar">
        <input
          placeholder="Rechercher nom, prénom, e-mail…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setOffset(0);
          }}
          style={{ minWidth: 240 }}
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
          <option value="pending">En attente</option>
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
        <span className="spacer" />
        <details className="column-picker">
          <summary className="btn">Colonnes{activeColumns.length ? ` (${activeColumns.length})` : ""}</summary>
          <div className="column-picker-panel">
            {OPTIONAL_COLUMNS.map((c) => (
              <label key={c.key} className="column-picker-item">
                <input
                  type="checkbox"
                  checked={visible.includes(c.key)}
                  onChange={() => toggle(c.key)}
                />
                {c.label}
              </label>
            ))}
          </div>
        </details>
      </div>

      <div className="card">
        {membersQuery.isLoading ? (
          <Loading />
        ) : membersQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={membersQuery.error} />
          </div>
        ) : membersQuery.data && membersQuery.data.items.length === 0 ? (
          <div className="empty-state">Aucun compte ne correspond à ces critères.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>E-mail</th>
                  <th>Statut</th>
                  {activeColumns.map((c) => (
                    <th key={c.key}>{c.label}</th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {membersQuery.data?.items.map((m) => (
                  <tr key={m.id}>
                    <td>
                      {memberDisplayName(m)} {m.is_superadmin ? <SuperadminBadge /> : null}
                    </td>
                    <td>{m.email}</td>
                    <td>
                      <StatusBadge status={m.status} />
                    </td>
                    {activeColumns.map((c) => (
                      <td key={c.key}>{c.render(m)}</td>
                    ))}
                    <td>
                      <Link className="btn btn-sm" to={`/members/${m.id}`}>
                        Voir
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {membersQuery.data ? (
        <Pagination
          total={membersQuery.data.total}
          limit={LIMIT}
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
