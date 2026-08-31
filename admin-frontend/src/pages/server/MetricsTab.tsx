import { useSystemMetrics } from "../../hooks/useSystem";
import { Badge } from "../../components/Badge";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { formatAgeShort, formatBytes, formatDuration, formatLoadPct } from "./format";
import { formatTimestamp } from "../../utils/date";

/** Meter severity: normal below 70%, warning below 90%, danger above. */
function meterClass(ratio: number): string {
  if (ratio >= 0.85) return "meter danger";
  if (ratio >= 0.6) return "meter warning";
  return "meter";
}

/** Colour a CPU load value by its share of total capacity (same thresholds as the meters). */
function loadColor(
  load: number | null | undefined,
  cpuCount: number | null | undefined,
): string | undefined {
  if (load === null || load === undefined || !cpuCount) return undefined;
  const ratio = load / cpuCount;
  if (ratio >= 0.9) return "var(--color-danger)";
  if (ratio >= 0.7) return "var(--color-warning)";
  return "var(--color-success)";
}

function LoadPct({
  load,
  cpuCount,
}: {
  load: number | null | undefined;
  cpuCount: number | null | undefined;
}) {
  return (
    <span style={{ color: loadColor(load, cpuCount), fontWeight: 600 }}>
      {formatLoadPct(load, cpuCount)}
    </span>
  );
}

function Meter({ label, used, total }: { label: string; used: number; total: number }) {
  const ratio = total > 0 ? used / total : 0;
  return (
    <div className={meterClass(ratio)}>
      <div className="meter-header">
        <span>{label}</span>
        <span className="meter-detail">
          {formatBytes(used)} / {formatBytes(total)} ({Math.round(ratio * 100)} %)
        </span>
      </div>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </div>
    </div>
  );
}

export function MetricsTab() {
  const metricsQuery = useSystemMetrics();

  if (metricsQuery.isLoading) return <Loading />;
  if (metricsQuery.isError) return <ErrorBanner error={metricsQuery.error} />;
  const m = metricsQuery.data;
  if (!m) return null;

  const openTotal =
    m.incidents.open_critical + m.incidents.open_error + m.incidents.open_warning;
  const memUsed =
    m.system.memory.total_bytes !== null && m.system.memory.available_bytes !== null
      ? m.system.memory.total_bytes - m.system.memory.available_bytes
      : null;

  return (
    <div className="stack-gap">
      <div className="stat-grid" style={{ marginBottom: 0 }}>
        <div className="stat-tile">
          <div className="stat-label">Base de données</div>
          <div className="stat-value">
            {m.database.reachable ? (
              <Badge variant="success">✓ Opérationnelle</Badge>
            ) : (
              <Badge variant="danger">✗ Injoignable</Badge>
            )}
          </div>
          <div className="stat-hint">
            {m.database.latency_ms !== null ? `Latence ${m.database.latency_ms} ms` : "—"}
          </div>
        </div>

        <div className="stat-tile">
          <div className="stat-label">Erreurs ouvertes</div>
          <div className="stat-value">
            {openTotal === 0 ? (
              <Badge variant="success">✓ Aucune</Badge>
            ) : (
              <span className={m.incidents.open_critical > 0 ? "badge badge-danger" : "badge badge-warning"}>
                {openTotal}
              </span>
            )}
          </div>
          <div className="stat-hint">
            {m.incidents.open_critical > 0
              ? `dont ${m.incidents.open_critical} critique${m.incidents.open_critical > 1 ? "s" : ""}`
              : `${m.incidents.last_24h} événement${m.incidents.last_24h > 1 ? "s" : ""} sur 24 h`}
          </div>
        </div>

        <div className="stat-tile">
          <div className="stat-label">Sauvegardes</div>
          <div className="stat-value">
            {/* Le bucket S3 est le SEUL lieu des sauvegardes : non configuré ou injoignable,
                il n'y a rien à dater — c'est l'alerte prioritaire de cette tuile. */}
            {!m.backups.storage_configured ? (
              <Badge variant="danger">✗ Aucune</Badge>
            ) : m.backups.storage_reachable === false ? (
              <Badge variant="danger">⚠ Bucket injoignable</Badge>
            ) : m.backups.db_backup_overdue || m.backups.media_backup_overdue ? (
              <Badge variant="danger">⚠ En retard</Badge>
            ) : m.backups.last_db_backup_at === null &&
              m.backups.last_media_backup_at === null ? (
              <span className="text-muted">Inconnues</span>
            ) : (
              <Badge variant="success">✓ À jour</Badge>
            )}
          </div>
          <div className="stat-hint">
            {!m.backups.storage_configured
              ? "bucket S3 non configuré"
              : `BDD ${formatAgeShort(m.backups.last_db_backup_at)} · médias ${formatAgeShort(m.backups.last_media_backup_at)}`}
          </div>
        </div>

        <div className="stat-tile">
          <div className="stat-label">API en ligne depuis</div>
          <div className="stat-value">{formatDuration(m.app.uptime_seconds)}</div>
          <div className="stat-hint">
            env. {m.app.environment} · Python {m.app.python_version}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <h3 className="section-title">Système</h3>
          {memUsed !== null && m.system.memory.total_bytes !== null ? (
            <Meter label="Mémoire (RAM)" used={memUsed} total={m.system.memory.total_bytes} />
          ) : null}
          <Meter
            label="Disque"
            used={m.system.disk.used_bytes}
            total={m.system.disk.total_bytes}
          />
          <dl className="kv-list">
            <dt>Charge CPU (1 / 5 / 15 min)</dt>
            <dd>
              {m.system.load_1m !== null ? (
                m.system.cpu_count ? (
                  // Load average as a share of total capacity (load ÷ cœurs).
                  <>
                    <LoadPct load={m.system.load_1m} cpuCount={m.system.cpu_count} />
                    {" / "}
                    <LoadPct load={m.system.load_5m} cpuCount={m.system.cpu_count} />
                    {" / "}
                    <LoadPct load={m.system.load_15m} cpuCount={m.system.cpu_count} />
                  </>
                ) : (
                  `${m.system.load_1m.toFixed(2)} / ${m.system.load_5m?.toFixed(2)} / ${m.system.load_15m?.toFixed(2)}`
                )
              ) : (
                "—"
              )}
              {m.system.cpu_count ? ` — ${m.system.cpu_count} cœurs` : ""}
            </dd>
            <dt>Espace disque libre</dt>
            <dd>{formatBytes(m.system.disk.free_bytes)}</dd>
          </dl>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <h3 className="section-title">Base de données</h3>
          <dl className="kv-list">
            <dt>Moteur</dt>
            <dd>{m.database.engine}</dd>
            <dt>Taille</dt>
            <dd>{formatBytes(m.database.size_bytes)}</dd>
            <dt>Connexions actives</dt>
            <dd>{m.database.active_connections ?? "—"}</dd>
          </dl>
        </div>
      </div>

      <p className="help-text">
        Instantané du {formatTimestamp(m.generated_at)} — actualisation
        automatique toutes les 30 secondes.
      </p>
    </div>
  );
}
