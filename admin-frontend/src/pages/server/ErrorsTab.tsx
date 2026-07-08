import { Fragment, useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerEvents } from "../../hooks/useSystem";
import { systemApi } from "../../api/system";
import { Badge } from "../../components/Badge";
import type { BadgeVariant } from "../../components/Badge";
import { Button } from "../../components/Button";
import { CopyButton } from "../../components/CopyButton";
import { RowActions } from "../../components/RowActions";
import { ErrorBanner } from "../../components/ErrorBanner";
import { QueryBoundary } from "../../components/QueryBoundary";
import { Pagination } from "../../components/Pagination";
import { PaginatedListControls } from "../../components/PaginatedListControls";
import { usePagination } from "../../hooks/usePagination";
import { isRowActivation } from "../../utils/rowActivation";
import type { ServerEvent, ServerEventLevel } from "../../types/api";

const LEVEL_LABELS: Record<ServerEventLevel, string> = {
  warning: "Avertissement",
  error: "Erreur",
  critical: "Critique",
};

/** Flatten a server event into a plain-text block suitable for pasting into a
 * ticket or a message. Omits fields that are empty. */
function formatEventForCopy(evt: ServerEvent): string {
  const lines = [
    `Date : ${new Date(evt.created_at).toLocaleString("fr-FR")}`,
    `Niveau : ${LEVEL_LABELS[evt.level] ?? evt.level}`,
    `Source : ${evt.source}`,
    `Message : ${evt.message}`,
  ];
  if (evt.path) {
    lines.push(
      `Requête : ${evt.http_method ?? ""} ${evt.path}${
        evt.status_code ? ` → ${evt.status_code}` : ""
      }`.trim(),
    );
  }
  if (evt.detail) lines.push("", "Détail :", evt.detail);
  if (evt.context) lines.push("", "Contexte :", JSON.stringify(evt.context, null, 2));
  lines.push("", `Identifiant : ${evt.id}`);
  return lines.join("\n");
}

const LEVEL_VARIANT: Record<ServerEventLevel, BadgeVariant> = {
  warning: "warning",
  error: "danger",
  critical: "danger",
};

export function ErrorsTab() {
  const [level, setLevel] = useState<"" | ServerEventLevel>("");
  const [source, setSource] = useState("");
  const [status, setStatus] = useState<"all" | "open" | "resolved">("open");
  const { pageSize, setPageSize, offset, setOffset } = usePagination(50);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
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

  // Selection is scoped to the rows currently on screen (server-side paging), so a
  // filter/page change makes a stale selection meaningless — drop it.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [level, source, status, offset, pageSize]);

  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function setPageSelection(events: ServerEvent[], checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const evt of events) {
        if (checked) next.add(evt.id);
        else next.delete(evt.id);
      }
      return next;
    });
  }

  const resolveMutation = useMutation({
    mutationFn: ({ id, resolved }: { id: string; resolved: boolean }) =>
      systemApi.resolveEvent(id, resolved),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["server-events"] });
      // The metrics tab shows open-incident counts — keep them in sync.
      queryClient.invalidateQueries({ queryKey: ["system-metrics"] });
    },
  });

  const bulkResolveMutation = useMutation({
    mutationFn: (ids: string[]) => systemApi.bulkResolveEvents(ids, true),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["server-events"] });
      queryClient.invalidateQueries({ queryKey: ["system-metrics"] });
      setSelectedIds(new Set());
    },
  });

  const filters = (
    <>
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
    </>
  );

  return (
    <>
      {resolveMutation.isError ? <ErrorBanner error={resolveMutation.error} /> : null}
      {bulkResolveMutation.isError ? <ErrorBanner error={bulkResolveMutation.error} /> : null}

      <PaginatedListControls
        data={eventsQuery.data}
        offset={offset}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        filters={filters}
      />

      {selectedIds.size > 0 ? (
        <div className="bulk-bar">
          <span>
            <strong>{selectedIds.size}</strong> ligne{selectedIds.size > 1 ? "s" : ""} sélectionnée
            {selectedIds.size > 1 ? "s" : ""}
          </span>
          <Button
            variant="primary"
            size="sm"
            disabled={bulkResolveMutation.isPending}
            onClick={() => bulkResolveMutation.mutate([...selectedIds])}
          >
            Résoudre la sélection
          </Button>
          <Button size="sm" onClick={() => setSelectedIds(new Set())}>
            Annuler
          </Button>
        </div>
      ) : null}

      <div className="card">
        <QueryBoundary query={eventsQuery} empty="Aucune erreur pour ces critères.">
          {(data) => {
            const allSelected =
              data.items.length > 0 && data.items.every((evt) => selectedIds.has(evt.id));
            const someSelected = data.items.some((evt) => selectedIds.has(evt.id));
            return (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th className="col-checkbox">
                      <input
                        type="checkbox"
                        aria-label="Tout sélectionner"
                        checked={allSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = someSelected && !allSelected;
                        }}
                        onChange={(e) => setPageSelection(data.items, e.target.checked)}
                      />
                    </th>
                    <th>Date</th>
                    <th>Niveau</th>
                    <th>Source</th>
                    <th>Message</th>
                    <th>Statut</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((evt) => (
                  <Fragment key={evt.id}>
                    <tr
                      className={`clickable-row${selectedIds.has(evt.id) ? " is-selected" : ""}`}
                      onClick={(e) => toggleRow(e, evt.id)}
                    >
                      <td className="col-checkbox">
                        <input
                          type="checkbox"
                          aria-label="Sélectionner cette ligne"
                          checked={selectedIds.has(evt.id)}
                          onChange={() => toggleSelected(evt.id)}
                        />
                      </td>
                      <td>{new Date(evt.created_at).toLocaleString("fr-FR")}</td>
                      <td>
                        <Badge variant={LEVEL_VARIANT[evt.level] ?? "neutral"}>
                          {LEVEL_LABELS[evt.level] ?? evt.level}
                        </Badge>
                      </td>
                      <td>
                        <Badge>{evt.source}</Badge>
                      </td>
                      <td>{evt.message}</td>
                      <td>
                        {evt.resolved ? (
                          <span className="text-muted">
                            Résolue{evt.resolved_by_label ? ` · ${evt.resolved_by_label}` : ""}
                          </span>
                        ) : (
                          <Badge variant="danger">Ouverte</Badge>
                        )}
                      </td>
                      <RowActions>
                        <Button
                          size="sm"
                          onClick={() => setExpanded(expanded === evt.id ? null : evt.id)}
                        >
                          {expanded === evt.id ? "Masquer" : "Détails"}
                        </Button>
                        <Button
                          size="sm"
                          disabled={resolveMutation.isPending}
                          onClick={() =>
                            resolveMutation.mutate({ id: evt.id, resolved: !evt.resolved })
                          }
                        >
                          {evt.resolved ? "Rouvrir" : "Résoudre"}
                        </Button>
                      </RowActions>
                    </tr>
                    {expanded === evt.id ? (
                      <tr>
                        <td colSpan={7}>
                          <div className="row-actions" style={{ marginBottom: 8 }}>
                            <CopyButton value={formatEventForCopy(evt)} label="Copier l'erreur" />
                          </div>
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
            );
          }}
        </QueryBoundary>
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
