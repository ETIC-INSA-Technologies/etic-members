import { Fragment, useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerEvents } from "../../hooks/useSystem";
import { systemApi } from "../../api/system";
import { Badge } from "../../components/Badge";
import type { BadgeVariant } from "../../components/Badge";
import { Button } from "../../components/Button";
import { CopyButton } from "../../components/CopyButton";
import { RowActions } from "../../components/RowActions";
import { BulkActionBar } from "../../components/BulkActionBar";
import { SelectAllCheckbox } from "../../components/SelectAllCheckbox";
import { ErrorBanner } from "../../components/ErrorBanner";
import { QueryBoundary } from "../../components/QueryBoundary";
import { Pagination } from "../../components/Pagination";
import { PaginatedListControls } from "../../components/PaginatedListControls";
import { usePagination } from "../../hooks/usePagination";
import { useRowSelection } from "../../hooks/useRowSelection";
import { useExpandedRow } from "../../hooks/useExpandedRow";
import { formatTimestamp } from "../../utils/date";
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
    `Date : ${formatTimestamp(evt.created_at)}`,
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
  const { expanded, toggleRow } = useExpandedRow();
  const { count, selectedKeys, isSelected, toggle, setPageSelection, clear, selectionState } =
    useRowSelection<ServerEvent>((evt) => evt.id);
  const queryClient = useQueryClient();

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
    clear();
  }, [clear, level, source, status, offset, pageSize]);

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
      clear();
    },
  });

  const filters = (
    <>
      <label className="sr-only" htmlFor="errors-level">
        Filtrer par niveau
      </label>
      <select
        id="errors-level"
        name="level-filter"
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
      <label className="sr-only" htmlFor="errors-source">
        Filtrer par source
      </label>
      <input
        id="errors-source"
        name="source-filter"
        placeholder="Filtrer par source (ex. backup, exception)"
        value={source}
        onChange={(e) => {
          setSource(e.target.value);
          setOffset(0);
        }}
      />
      <label className="sr-only" htmlFor="errors-status">
        Filtrer par statut
      </label>
      <select
        id="errors-status"
        name="status-filter"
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

      <BulkActionBar
        count={count}
        onClear={clear}
        label={
          <>
            <strong>{count}</strong> ligne{count > 1 ? "s" : ""} sélectionnée
            {count > 1 ? "s" : ""}
          </>
        }
      >
        <Button
          variant="primary"
          size="sm"
          disabled={bulkResolveMutation.isPending}
          onClick={() => bulkResolveMutation.mutate([...selectedKeys])}
        >
          Résoudre la sélection
        </Button>
      </BulkActionBar>

      <div className="card">
        <QueryBoundary query={eventsQuery} empty="Aucune erreur pour ces critères.">
          {(data) => {
            const { allSelected, someSelected } = selectionState(data.items);
            return (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th className="col-checkbox">
                      <SelectAllCheckbox
                        checked={allSelected}
                        indeterminate={someSelected && !allSelected}
                        onChange={(checked) => setPageSelection(data.items, checked)}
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
                  {data.items.map((evt) => {
                    const isExpanded = expanded === evt.id;
                    return (
                  <Fragment key={evt.id}>
                    <tr
                      className={`clickable-row${isSelected(evt) ? " is-selected" : ""}${
                        isExpanded ? " is-expanded" : ""
                      }`}
                      aria-expanded={isExpanded}
                      onClick={(e) => toggleRow(e, evt.id)}
                    >
                      <td className="col-checkbox">
                        <label className="sr-only" htmlFor={`select-evt-${evt.id}`}>
                          Sélectionner cette ligne
                        </label>
                        <input
                          id={`select-evt-${evt.id}`}
                          type="checkbox"
                          name="select-row"
                          checked={isSelected(evt)}
                          onChange={() => toggle(evt)}
                        />
                      </td>
                      <td>{formatTimestamp(evt.created_at)}</td>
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
                        {/* Pas de bouton « Détails » : cliquer la ligne l'ouvre déjà (toggleRow). La
                            copie est à portée sans déplier la ligne. */}
                        <CopyButton value={formatEventForCopy(evt)} label="Copier l'erreur" />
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
                    {isExpanded ? (
                      <tr className="row-detail">
                        <td colSpan={7}>
                          {evt.path ? (
                            <p className="help-text">
                              Requête :{" "}
                              <span className="mono">
                                {evt.http_method} {evt.path}
                                {evt.status_code ? ` · ${evt.status_code}` : ""}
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
                              Résolue le {formatTimestamp(evt.resolved_at)}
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
                    );
                  })}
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
