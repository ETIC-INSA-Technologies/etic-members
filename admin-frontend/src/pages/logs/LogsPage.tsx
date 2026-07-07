import { Fragment, useState } from "react";
import type { MouseEvent } from "react";
import { useLogs } from "../../hooks/useLogs";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { Pagination } from "../../components/Pagination";
import { ListControls } from "../../components/ListControls";
import { usePagination } from "../../hooks/usePagination";
import { RequirePermission } from "../../components/RequirePermission";
import { isRowActivation } from "../../utils/rowActivation";

export function LogsPage() {
  return (
    <RequirePermission anyOf={["logs.read"]}>
      <LogsPageContent />
    </RequirePermission>
  );
}

function LogsPageContent() {
  const [action, setAction] = useState("");
  const [resourceType, setResourceType] = useState("");
  const { pageSize, setPageSize, offset, setOffset } = usePagination(50);
  const [expanded, setExpanded] = useState<string | null>(null);

  function toggleRow(e: MouseEvent<HTMLTableRowElement>, id: string) {
    if (!isRowActivation(e)) return;
    setExpanded((cur) => (cur === id ? null : id));
  }

  const logsQuery = useLogs({
    action: action || undefined,
    resource_type: resourceType || undefined,
    limit: pageSize,
    offset,
  });

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Logs</h1>
          <p>Actions sensibles journalisées (lecture seule).</p>
        </div>
      </div>

      <div className="toolbar">
        <input
          placeholder="Filtrer par action (ex. member.created)"
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
            setOffset(0);
          }}
          style={{ minWidth: 220 }}
        />
        <input
          placeholder="Filtrer par type de ressource (ex. member)"
          value={resourceType}
          onChange={(e) => {
            setResourceType(e.target.value);
            setOffset(0);
          }}
          style={{ minWidth: 220 }}
        />
      </div>

      {logsQuery.data ? (
        <ListControls
          total={logsQuery.data.total}
          offset={offset}
          count={logsQuery.data.items.length}
          pageSize={pageSize}
          onPageSizeChange={setPageSize}
        />
      ) : null}

      <div className="card">
        {logsQuery.isLoading ? (
          <Loading />
        ) : logsQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={logsQuery.error} />
          </div>
        ) : logsQuery.data && logsQuery.data.items.length === 0 ? (
          <div className="empty-state">Aucun événement pour ces critères.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Acteur</th>
                  <th>Action</th>
                  <th>Ressource</th>
                  <th>IP</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {logsQuery.data?.items.map((log) => (
                  <Fragment key={log.id}>
                    <tr className="clickable-row" onClick={(e) => toggleRow(e, log.id)}>
                      <td>{new Date(log.created_at).toLocaleString("fr-FR")}</td>
                      <td>{log.actor_label ?? (log.actor_member_id ? "Inconnu" : "—")}</td>
                      <td>
                        <span className="badge">{log.action}</span>
                      </td>
                      <td>
                        {log.resource_label ?? log.resource_type}
                      </td>
                      <td className="text-muted">{log.ip_address ?? "—"}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setExpanded(expanded === log.id ? null : log.id)}
                        >
                          {expanded === log.id ? "Masquer" : "Détails"}
                        </button>
                      </td>
                    </tr>
                    {expanded === log.id ? (
                      <tr>
                        <td colSpan={6}>
                          <div className="field-row">
                            <div className="field" style={{ flex: 1 }}>
                              <label>Ancienne valeur</label>
                              <pre className="mono">{JSON.stringify(log.old_value ?? {}, null, 2)}</pre>
                            </div>
                            <div className="field" style={{ flex: 1 }}>
                              <label>Nouvelle valeur</label>
                              <pre className="mono">{JSON.stringify(log.new_value ?? {}, null, 2)}</pre>
                            </div>
                          </div>
                          <p className="help-text">
                            Acteur (id) : <span className="mono">{log.actor_member_id ?? "—"}</span>
                          </p>
                          <p className="help-text">
                            Ressource : {log.resource_type}
                            {log.resource_id ? (
                              <>
                                {" "}
                                (id : <span className="mono">{log.resource_id}</span>)
                              </>
                            ) : null}
                          </p>
                          <p className="help-text">User-Agent : {log.user_agent ?? "—"}</p>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {logsQuery.data ? (
        <Pagination
          total={logsQuery.data.total}
          limit={pageSize}
          offset={offset}
          onOffsetChange={setOffset}
        />
      ) : null}
    </div>
  );
}
