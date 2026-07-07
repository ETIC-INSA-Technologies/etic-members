import { Fragment, useState } from "react";
import type { MouseEvent } from "react";
import { useLogs } from "../../hooks/useLogs";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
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
      <PageHeader title="Logs" subtitle="Actions sensibles journalisées (lecture seule)." />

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
        <QueryBoundary query={logsQuery} empty="Aucun événement pour ces critères.">
          {(data) => (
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
                  {data.items.map((log) => (
                  <Fragment key={log.id}>
                    <tr className="clickable-row" onClick={(e) => toggleRow(e, log.id)}>
                      <td>{new Date(log.created_at).toLocaleString("fr-FR")}</td>
                      <td>{log.actor_label ?? (log.actor_member_id ? "Inconnu" : "—")}</td>
                      <td>
                        <Badge>{log.action}</Badge>
                      </td>
                      <td>
                        {log.resource_label ?? log.resource_type}
                      </td>
                      <td className="text-muted">{log.ip_address ?? "—"}</td>
                      <td>
                        <Button
                          size="sm"
                          onClick={() => setExpanded(expanded === log.id ? null : log.id)}
                        >
                          {expanded === log.id ? "Masquer" : "Détails"}
                        </Button>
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
        </QueryBoundary>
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
