import { useSystemMetrics } from "../../hooks/useSystem";
import { StatTile } from "../../components/StatTile";
import { usageTone } from "../../utils/usageTone";
import type { Tone } from "../../utils/usageTone";
import type { SystemMetrics } from "../../types/api";
import { ErrorBanner } from "../../components/ErrorBanner";
import { formatAgeShort, formatBytes, formatDuration, formatLoadPct } from "./format";
import { formatTimestamp } from "../../utils/date";
import { SkeletonCard } from "../../components/Skeleton";

/** CPU load as a share of capacity; coloured only when it warrants attention. */
function LoadPct({
  load,
  cpuCount,
}: {
  load: number | null | undefined;
  cpuCount: number | null | undefined;
}) {
  const tone = load === null || load === undefined || !cpuCount ? "neutral" : usageTone(load / cpuCount);
  return (
    <span className={tone === "warn" || tone === "danger" ? `tone-${tone}` : undefined} style={{ fontWeight: 600 }}>
      {formatLoadPct(load, cpuCount)}
    </span>
  );
}

const METER_CLASS = { ok: "meter", neutral: "meter", warn: "meter warning", danger: "meter danger" } as const;

function Meter({ label, used, total }: { label: string; used: number; total: number }) {
  const ratio = total > 0 ? used / total : 0;
  return (
    <div className={METER_CLASS[usageTone(ratio)]}>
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

function backupsTile(backups: SystemMetrics["backups"]): { value: string; tone: Tone } {
  if (!backups.storage_configured) return { value: "Aucune", tone: "danger" };
  if (backups.storage_reachable === false) return { value: "Bucket injoignable", tone: "danger" };
  if (backups.db_backup_overdue || backups.media_backup_overdue) return { value: "En retard", tone: "danger" };
  if (backups.last_db_backup_at === null && backups.last_media_backup_at === null) {
    return { value: "Inconnues", tone: "neutral" };
  }
  return { value: "À jour", tone: "ok" };
}

export function MetricsTab() {
  const metricsQuery = useSystemMetrics();

  if (metricsQuery.isLoading) return <SkeletonCard lines={4} />;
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
        <StatTile
          label="Base de données"
          value={m.database.reachable ? "Opérationnelle" : "Injoignable"}
          tone={m.database.reachable ? "ok" : "danger"}
          hint={m.database.latency_ms !== null ? `Latence ${m.database.latency_ms} ms` : "—"}
        />

        <StatTile
          label="Erreurs ouvertes"
          value={openTotal === 0 ? "Aucune" : openTotal}
          tone={openTotal === 0 ? "ok" : m.incidents.open_critical > 0 ? "danger" : "warn"}
          hint={
            m.incidents.open_critical > 0
              ? `dont ${m.incidents.open_critical} critique${m.incidents.open_critical > 1 ? "s" : ""}`
              : `${m.incidents.last_24h} événement${m.incidents.last_24h > 1 ? "s" : ""} sur 24 h`
          }
        />

        {/* Le bucket S3 est le SEUL lieu des sauvegardes : non configuré ou injoignable,
            il n'y a rien à dater — c'est l'alerte prioritaire de cette tuile. */}
        <StatTile
          label="Sauvegardes"
          {...backupsTile(m.backups)}
          hint={
            !m.backups.storage_configured
              ? "Bucket S3 non configuré"
              : `Base ${formatAgeShort(m.backups.last_db_backup_at)} · médias ${formatAgeShort(m.backups.last_media_backup_at)}`
          }
        />

        <StatTile
          label="API en ligne depuis"
          value={formatDuration(m.app.uptime_seconds)}
          hint={`Environnement ${m.app.environment} · Python ${m.app.python_version}`}
        />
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
