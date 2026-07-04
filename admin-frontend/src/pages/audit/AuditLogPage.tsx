import { Fragment, useState } from "react";
import { useAuditLogs } from "../../hooks/useAuditLogs";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { Pagination } from "../../components/Pagination";
import { RequirePermission } from "../../components/RequirePermission";

const LIMIT = 50;

export function AuditLogPage() {
  return (
    <RequirePermission anyOf={["audit.read"]}>
      <AuditLogPageContent />
    </RequirePermission>
  );
}

function AuditLogPageContent() {
  const [action, setAction] = useState("");
  const [resourceType, setResourceType] = useState("");
  const [offset, setOffset] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);

  const logsQuery = useAuditLogs({
    action: action || undefined,
    resource_type: resourceType || undefined,
    limit: LIMIT,
    offset,
  });

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Journal d'audit</h1>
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
                    <tr>
                      <td>{new Date(log.created_at).toLocaleString("fr-FR")}</td>
                      <td className="mono">{log.actor_member_id ?? "—"}</td>
                      <td>
                        <span className="badge">{log.action}</span>
                      </td>
                      <td>
                        {log.resource_type}
                        {log.resource_id ? <span className="mono text-muted"> #{log.resource_id.slice(0, 8)}</span> : null}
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
        <Pagination total={logsQuery.data.total} limit={LIMIT} offset={offset} onOffsetChange={setOffset} />
      ) : null}
    </div>
  );
}
