import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMembers } from "../../hooks/useMembers";
import { useGroups } from "../../hooks/useGroups";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { membersApi } from "../../api/members";
import { StatusBadge } from "../../components/StatusBadge";
import { memberDisplayName } from "../../utils/memberName";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { Pagination } from "../../components/Pagination";
import { PermissionGate } from "../../components/PermissionGate";
import { MemberFormModal } from "./MemberFormModal";
import type { AccountType, MemberStatus } from "../../types/api";

const LIMIT = 25;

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
                  <th />
                </tr>
              </thead>
              <tbody>
                {membersQuery.data?.items.map((m) => (
                  <tr key={m.id}>
                    <td>{memberDisplayName(m)}</td>
                    <td>{m.email}</td>
                    <td>
                      <StatusBadge status={m.status} />
                    </td>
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
