import type { BackupBucketInfo } from "../../types/api";
import { useBackups } from "../../hooks/useSystem";
import { Badge } from "../../components/Badge";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { formatAge, formatBytes, formatDateTime, formatDuration } from "./format";

function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <Badge>Aucune sauvegarde</Badge>;
  if (overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  return <Badge variant="success">✓ À jour</Badge>;
}

/** One backup set (DB or media), listed from the S3 bucket Dokploy backs up to. */
function BackupBucketCard({ title, info }: { title: string; info: BackupBucketInfo }) {
  return (
    <div className="card">
      <div className="card-body">
        <h3 className="section-title">{title}</h3>
        {!info.available ? (
          <div className="empty-state">
            Stockage S3 non configuré ou injoignable ({info.location}) — les sauvegardes sont
            gérées par Dokploy. Renseignez les variables <span className="mono">BACKUP_S3_*</span>{" "}
            pour afficher leur état ici.
          </div>
        ) : info.count === 0 ? (
          <div className="empty-state">
            Aucune archive trouvée dans <span className="mono">{info.location}</span>. La première
            apparaîtra après la prochaine exécution de la tâche de sauvegarde Dokploy.
          </div>
        ) : (
          <>
            <p className="help-text" style={{ marginBottom: 10 }}>
              Cadence attendue : toutes les {formatDuration(info.interval_seconds)} · emplacement :{" "}
              <span className="mono">{info.location}</span>
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Archive</th>
                    <th>Date</th>
                    <th>Ancienneté</th>
                    <th>Taille</th>
                  </tr>
                </thead>
                <tbody>
                  {info.backups.map((b) => (
                    <tr key={b.name}>
                      <td className="mono">{b.name}</td>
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
          <div className="stat-label">Sauvegarde media</div>
          <div className="stat-value">
            <FreshnessBadge overdue={media.available ? media.overdue : null} />
          </div>
          <div className="stat-hint">{formatAge(media.last_backup_at)}</div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Archives conservées</div>
          <div className="stat-value">
            {db.available || media.available ? db.count + media.count : "—"}
          </div>
          <div className="stat-hint">
            {formatBytes(db.total_size_bytes + media.total_size_bytes)} au total (S3)
          </div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Espace disque libre</div>
          <div className="stat-value">{formatBytes(data.disk.free_bytes)}</div>
          <div className="stat-hint">sur {formatBytes(data.disk.total_bytes)}</div>
        </div>
      </div>

      <BackupBucketCard title="Base de données (pg_dump → S3)" info={db} />
      <BackupBucketCard title="Media — photos & PDF d'adhésion (volume → S3)" info={media} />
    </div>
  );
}
