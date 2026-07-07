import { useBackups } from "../../hooks/useSystem";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { formatAge, formatBytes, formatDateTime, formatDuration, volumeLabel } from "./format";

function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <span className="badge">Aucune sauvegarde</span>;
  if (overdue) return <span className="badge badge-danger">⚠ En retard</span>;
  return <span className="badge badge-success">✓ À jour</span>;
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
          <div className="stat-hint">
            sur {formatBytes(data.disk.total_bytes)}
            {volumeLabel(data.disk) ? ` — volume ${volumeLabel(data.disk)}` : ""}
          </div>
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
              <p className="help-text" style={{ marginBottom: 10 }}>
                Cadence : toutes les {formatDuration(db.interval_seconds)} · rétention :{" "}
                {db.retention_days} jours · répertoire : <span className="mono">{db.directory}</span>
              </p>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Fichier</th>
                      <th>Date</th>
                      <th>Ancienneté</th>
                      <th>Taille</th>
                    </tr>
                  </thead>
                  <tbody>
                    {db.backups.map((b) => (
                      <tr key={b.filename}>
                        <td className="mono">{b.filename}</td>
                        <td>{formatDateTime(b.created_at)}</td>
                        <td className="text-muted">{formatAge(b.created_at)}</td>
                        <td className="num">{formatBytes(b.size_bytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
                <dt>Cadence / rétention</dt>
                <dd>
                  cycle toutes les {formatDuration(media.interval_seconds)} ·{" "}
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
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Snapshot</th>
                        <th>Date</th>
                        <th>Fichiers</th>
                        <th>Taille (logique)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {media.snapshots.map((s) => (
                        <tr key={s.name}>
                          <td className="mono">{s.name}</td>
                          <td>{formatDateTime(s.created_at)}</td>
                          <td className="num">{s.file_count}</td>
                          <td className="num">{formatBytes(s.size_bytes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
