import { Fragment, useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerEvents } from "../../hooks/useSystem";
import { systemApi } from "../../api/system";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { Pagination } from "../../components/Pagination";
import { ListControls } from "../../components/ListControls";
import { usePagination } from "../../hooks/usePagination";
import { isRowActivation } from "../../utils/rowActivation";
import type { ServerEventLevel } from "../../types/api";

const LEVEL_LABELS: Record<ServerEventLevel, string> = {
  warning: "Avertissement",
  error: "Erreur",
  critical: "Critique",
};

const LEVEL_CLASS: Record<ServerEventLevel, string> = {
  warning: "badge-warning",
  error: "badge-danger",
  critical: "badge-danger",
};

export function ErrorsTab() {
  const [level, setLevel] = useState<"" | ServerEventLevel>("");
  const [source, setSource] = useState("");
  const [status, setStatus] = useState<"all" | "open" | "resolved">("open");
  const { pageSize, setPageSize, offset, setOffset } = usePagination(50);
  const [expanded, setExpanded] = useState<string | null>(null);
  const queryClient = useQueryClient();

  function toggleRow(e: MouseEvent<HTMLTableRowElement>, id: string) {
    if (!isRowActivation(e)) return;
    setExpanded((cur) => (cur === id ? null : id));
  }

  const eventsQuery = useServerEvents({
    level: level || undefined,
    source: source || undefined,
    resolved: status === "all" ? undefined : status === "resolved",
    limit: pageSize,
    offset,
  });

  const resolveMutation = useMutation({
    mutationFn: ({ id, resolved }: { id: string; resolved: boolean }) =>
      systemApi.resolveEvent(id, resolved),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["server-events"] });
      // The metrics tab shows open-incident counts — keep them in sync.
      queryClient.invalidateQueries({ queryKey: ["system-metrics"] });
    },
  });

  return (
    <>
      <div className="toolbar">
        <select
          value={level}
          onChange={(e) => {
            setLevel(e.target.value as "" | ServerEventLevel);
            setOffset(0);
          }}
        >
          <option value="">Tous les niveaux</option>
          <option value="warning">Avertissement</option>
          <option value="error">Erreur</option>
          <option value="critical">Critique</option>
        </select>
        <input
          placeholder="Filtrer par source (ex. backup, exception)"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setOffset(0);
          }}
          style={{ minWidth: 220 }}
        />
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as "all" | "open" | "resolved");
            setOffset(0);
          }}
        >
          <option value="open">Non résolues</option>
          <option value="resolved">Résolues</option>
          <option value="all">Toutes</option>
        </select>
      </div>

      {resolveMutation.isError ? <ErrorBanner error={resolveMutation.error} /> : null}

      {eventsQuery.data ? (
        <ListControls
          total={eventsQuery.data.total}
          offset={offset}
          count={eventsQuery.data.items.length}
          pageSize={pageSize}
          onPageSizeChange={setPageSize}
        />
      ) : null}

      <div className="card">
        {eventsQuery.isLoading ? (
          <Loading />
        ) : eventsQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={eventsQuery.error} />
          </div>
        ) : eventsQuery.data && eventsQuery.data.items.length === 0 ? (
          <div className="empty-state">Aucune erreur pour ces critères.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Niveau</th>
                  <th>Source</th>
                  <th>Message</th>
                  <th>Statut</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {eventsQuery.data?.items.map((evt) => (
                  <Fragment key={evt.id}>
                    <tr className="clickable-row" onClick={(e) => toggleRow(e, evt.id)}>
                      <td>{new Date(evt.created_at).toLocaleString("fr-FR")}</td>
                      <td>
                        <span className={`badge ${LEVEL_CLASS[evt.level] ?? ""}`}>
                          {LEVEL_LABELS[evt.level] ?? evt.level}
                        </span>
                      </td>
                      <td>
                        <span className="badge">{evt.source}</span>
                      </td>
                      <td>{evt.message}</td>
                      <td>
                        {evt.resolved ? (
                          <span className="text-muted">
                            Résolue{evt.resolved_by_label ? ` · ${evt.resolved_by_label}` : ""}
                          </span>
                        ) : (
                          <span className="badge badge-danger">Ouverte</span>
                        )}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setExpanded(expanded === evt.id ? null : evt.id)}
                        >
                          {expanded === evt.id ? "Masquer" : "Détails"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ marginLeft: 6 }}
                          disabled={resolveMutation.isPending}
                          onClick={() =>
                            resolveMutation.mutate({ id: evt.id, resolved: !evt.resolved })
                          }
                        >
                          {evt.resolved ? "Rouvrir" : "Résoudre"}
                        </button>
                      </td>
                    </tr>
                    {expanded === evt.id ? (
                      <tr>
                        <td colSpan={6}>
                          {evt.path ? (
                            <p className="help-text">
                              Requête :{" "}
                              <span className="mono">
                                {evt.http_method} {evt.path}
                                {evt.status_code ? ` → ${evt.status_code}` : ""}
                              </span>
                            </p>
                          ) : null}
                          {evt.detail ? (
                            <div className="field">
                              <label>Détail</label>
                              <pre className="mono" style={{ maxHeight: 320, overflow: "auto" }}>
                                {evt.detail}
                              </pre>
                            </div>
                          ) : null}
                          {evt.context ? (
                            <div className="field">
                              <label>Contexte</label>
                              <pre className="mono">{JSON.stringify(evt.context, null, 2)}</pre>
                            </div>
                          ) : null}
                          {evt.resolved && evt.resolved_at ? (
                            <p className="help-text">
                              Résolue le {new Date(evt.resolved_at).toLocaleString("fr-FR")}
                              {evt.resolved_by_label ? ` par ${evt.resolved_by_label}` : ""}
                            </p>
                          ) : null}
                          <p className="help-text">
                            Identifiant : <span className="mono">{evt.id}</span>
                          </p>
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

      {eventsQuery.data ? (
        <Pagination
          total={eventsQuery.data.total}
          limit={pageSize}
          offset={offset}
          onOffsetChange={setOffset}
        />
      ) : null}
    </>
  );
}
