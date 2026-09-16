import { Fragment, useState } from "react";
import { useLogs, useLogFacets } from "../../hooks/useLogs";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { Pagination } from "../../components/Pagination";
import { PaginatedListControls } from "../../components/PaginatedListControls";
import { usePagination } from "../../hooks/usePagination";
import { RequirePermission } from "../../components/RequirePermission";
import { useExpandedRow } from "../../hooks/useExpandedRow";
import { formatTimestamp } from "../../utils/date";
import { auditActionLabel } from "../../utils/auditActions";
import { ChevronIcon } from "../../components/Icons";

export function LogsPage() {
  return (
    <RequirePermission anyOf={["eticmembers.system.manage"]}>
      <LogsPageContent />
    </RequirePermission>
  );
}

function LogsPageContent() {
  const [action, setAction] = useState("");
  const [resourceType, setResourceType] = useState("");
  const { pageSize, setPageSize, offset, setOffset } = usePagination(50);
  const { expanded, toggleRow } = useExpandedRow();

  const logsQuery = useLogs({
    action: action || undefined,
    resource_type: resourceType || undefined,
    limit: pageSize,
    offset,
  });
  const facetsQuery = useLogFacets();

  return (
    <div className="page">
      <PageHeader title="Logs" />

      <PaginatedListControls
        data={logsQuery.data}
        offset={offset}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        activeFilterCount={[action.trim(), resourceType.trim()].filter(Boolean).length}
        filters={
          <>
            <label className="sr-only" htmlFor="logs-action">
              Filtrer par action
            </label>
            <input
              id="logs-action"
              name="action-filter"
              list="log-actions"
              placeholder="Filtrer par action"
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setOffset(0);
              }}
            />
            <datalist id="log-actions">
              {(facetsQuery.data?.actions ?? []).map((a) => (
                <option key={a} value={a}>
                  {auditActionLabel(a)}
                </option>
              ))}
            </datalist>
            <label className="sr-only" htmlFor="logs-resource-type">
              Filtrer par type de ressource
            </label>
            <input
              id="logs-resource-type"
              name="resource-type-filter"
              list="log-resource-types"
              placeholder="Filtrer par type de ressource"
              value={resourceType}
              onChange={(e) => {
                setResourceType(e.target.value);
                setOffset(0);
              }}
            />
            <datalist id="log-resource-types">
              {(facetsQuery.data?.resource_types ?? []).map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </>
        }
      />

      <div className="card">
        <QueryBoundary query={logsQuery} empty="Aucun événement pour ces critères.">
          {(data) => (
            <div className="table-wrap">
              <table className="table-cards logs-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Acteur</th>
                    <th>Action</th>
                    <th>Ressource</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((log) => {
                    const isExpanded = expanded === log.id;
                    return (
                  <Fragment key={log.id}>
                    <tr
                      className={`clickable-row${isExpanded ? " is-expanded" : ""}`}
                      aria-expanded={isExpanded}
                      onClick={(e) => toggleRow(e, log.id)}
                    >
                      <td>
                        <span className="row-expand-toggle">
                          <ChevronIcon size={14} className="row-expand-chevron" />
                          {formatTimestamp(log.created_at)}
                        </span>
                      </td>
                      <td data-label="Acteur">{log.actor_label ?? (log.actor_member_id ? "Inconnu" : "—")}</td>
                      <td data-label="Action">
                        {auditActionLabel(log.action)}
                        <span className="cell-sub mono">{log.action}</span>
                      </td>
                      <td data-label="Ressource">{log.resource_label ?? log.resource_type}</td>
                    </tr>
                    {isExpanded ? (
                      <tr className="row-detail">
                        <td colSpan={4}>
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
                    );
                  })}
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
