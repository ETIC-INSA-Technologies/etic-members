import { useBackups } from "../../hooks/useSystem";
import { Badge } from "../../components/Badge";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { formatAge, formatBytes } from "./format";
import { formatDateTime } from "../../utils/date";

function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <Badge>Aucune sauvegarde</Badge>;
  if (overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  return <Badge variant="success">✓ À jour</Badge>;
}

/** The schedule actually in force — the CRON stored in the settings, and when it next
 * fires. Both come from the backend, which reads the same rows as the backup services. */
function Cadence({ cron, nextRunAt }: { cron: string; nextRunAt: string | null }) {
  return (
    <>
      <span className="mono">{cron}</span> <span className="text-muted">(UTC)</span>
      {nextRunAt ? <> · prochaine exécution le {formatDateTime(nextRunAt)}</> : null}
    </>
  );
}

interface BackupRow {
  key: string;
  name: string;
  created_at: string;
  size_bytes: number;
}

/** Shared table for both backup lists (DB dumps and media snapshots) so they render
 * with the same columns and styling. `nameLabel`/`sizeLabel` cover the wording that
 * legitimately differs between the two. */
function BackupTable({
  nameLabel,
  sizeLabel = "Taille",
  rows,
}: {
  nameLabel: string;
  sizeLabel?: string;
  rows: BackupRow[];
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>{nameLabel}</th>
            <th>Date</th>
            <th>Ancienneté</th>
            <th>{sizeLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="mono">{r.name}</td>
              <td>{formatDateTime(r.created_at)}</td>
              <td className="text-muted">{formatAge(r.created_at)}</td>
              <td className="num">{formatBytes(r.size_bytes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BackupsTab() {
  const backupsQuery = useBackups();

  if (backupsQuery.isLoading) return <Loading />;
  if (backupsQuery.isError) return <ErrorBanner error={backupsQuery.error} />;
  const data = backupsQuery.data;
  if (!data) return null;

  const db = data.database;
  const media = data.media;

  return (
    <div className="stack-gap">
      <div className="stat-grid" style={{ marginBottom: 0 }}>
        <div className="stat-tile">
          <div className="stat-label">Sauvegarde base de données</div>
          <div className="stat-value">
            <FreshnessBadge overdue={db.available ? db.overdue : null} />
          </div>
          <div className="stat-hint">{formatAge(db.last_backup_at)}</div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Dumps conservés</div>
          <div className="stat-value">{db.available ? db.count : "—"}</div>
          <div className="stat-hint">{formatBytes(db.total_size_bytes)} au total</div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Snapshots media</div>
          <div className="stat-value">{media.available ? media.snapshots.length : "—"}</div>
          <div className="stat-hint">
            {formatBytes(media.real_disk_usage_bytes)} réellement occupés
          </div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Espace disque libre</div>
          <div className="stat-value">{formatBytes(data.disk.free_bytes)}</div>
          <div className="stat-hint">sur {formatBytes(data.disk.total_bytes)}</div>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <h3 className="section-title">Base de données (pg_dump)</h3>
          {!db.available ? (
            <div className="empty-state">
              Volume de sauvegardes non monté ({db.directory}) — normal en environnement de
              développement local.
            </div>
          ) : db.count === 0 ? (
            <div className="empty-state">
              Aucun dump trouvé. La première sauvegarde apparaîtra après le prochain cycle du
              service backup.
            </div>
          ) : (
            <>
              <dl className="kv-list" style={{ marginBottom: 12 }}>
                <dt>Cadence / rétention</dt>
                <dd>
                  <Cadence cron={db.cron} nextRunAt={db.next_run_at} /> · {db.max_count} sauvegardes
                  conservées
                </dd>
                <dt>Répertoire</dt>
                <dd>
                  <span className="mono">{db.directory}</span>
                </dd>
              </dl>
              <BackupTable
                nameLabel="Fichier"
                rows={db.backups.map((b) => ({
                  key: b.filename,
                  name: b.filename,
                  created_at: b.created_at,
                  size_bytes: b.size_bytes,
                }))}
              />
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <h3 className="section-title">Media (photos & PDF d'adhésion)</h3>
          {!media.available ? (
            <div className="empty-state">
              Volume de sauvegardes media non monté ({media.directory}) — normal en environnement
              de développement local.
            </div>
          ) : (
            <>
              <dl className="kv-list" style={{ marginBottom: 12 }}>
                <dt>Miroir (copie de référence)</dt>
                <dd>
                  {media.mirror_file_count} fichier{media.mirror_file_count > 1 ? "s" : ""} ·{" "}
                  {formatBytes(media.mirror_size_bytes)} · mis à jour{" "}
                  {formatAge(media.mirror_updated_at)}
                </dd>
                {media.snapshots.length > 0 ? (
                  <>
                    <dt>Dernier snapshot</dt>
                    <dd>
                      {media.snapshots[0].file_count} fichier
                      {media.snapshots[0].file_count > 1 ? "s" : ""} ·{" "}
                      {formatBytes(media.snapshots[0].size_bytes)} ·{" "}
                      {formatAge(media.snapshots[0].created_at)}
                    </dd>
                  </>
                ) : null}
                <dt>Cadence / rétention</dt>
                <dd>
                  <Cadence cron={media.cron} nextRunAt={media.next_run_at} /> ·{" "}
                  {media.max_snapshots} snapshots conservés
                </dd>
                <dt>Espace réellement occupé</dt>
                <dd>
                  {formatBytes(media.real_disk_usage_bytes)}{" "}
                  <span className="text-muted">
                    (les snapshots partagent les fichiers inchangés avec le miroir)
                  </span>
                </dd>
              </dl>
              {media.snapshots.length === 0 ? (
                <div className="empty-state">Aucun snapshot pour le moment.</div>
              ) : (
                <BackupTable
                  nameLabel="Snapshot"
                  sizeLabel="Taille (logique)"
                  rows={media.snapshots.map((s) => ({
                    key: s.name,
                    name: s.name,
                    created_at: s.created_at,
                    size_bytes: s.size_bytes,
                  }))}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
