import { isBackupRunActive, useBackups, useRunBackup } from "../../hooks/useSystem";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { BackupIcon } from "../../components/Icons";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { formatAge, formatBytes } from "./format";
import { formatDateTime } from "../../utils/date";
import type {
  BackupRun,
  BackupStorageInfo,
  BackupTarget,
  DbDatabaseBackups,
} from "../../types/api";

/*
 * Les sauvegardes ne vivent PLUS sur le serveur : chaque cycle dumpe les bases (ou archive
 * les médias), VÉRIFIE l'artefact, le CHIFFRE et l'envoie dans le bucket S3 — la seule
 * copie qui existe, et celle qui survit à la perte du serveur. Cette page est donc
 * l'inventaire du bucket, rien d'autre : pas d'espace disque local, pas de volumes.
 * Tous les états sont calculés par le backend — la page n'infère rien.
 */

function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <Badge>Aucune sauvegarde</Badge>;
  if (overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  return <Badge variant="success">✓ À jour</Badge>;
}

/** État d'UN artefact du bucket : complet (manifeste déposé après vérification) ou envoi
 * interrompu — non vide, daté de frais, mais qui ne restaurera rien. */
function CompletenessBadge({ complete }: { complete: boolean }) {
  if (complete) return <Badge variant="success">✓ Complète</Badge>;
  return (
    <span
      className="badge badge-danger"
      title="Objet présent sans son manifeste : l'envoi a été interrompu. Cet artefact ne restaurera rien ; le prochain cycle réussi le retire."
    >
      Incomplète
    </span>
  );
}

/** Badge d'ensemble du stockage (tuile en tête de page + en-tête de carte). */
function StorageBadge({ storage }: { storage: BackupStorageInfo }) {
  if (!storage.configured) return <Badge variant="danger">✗ Non configuré</Badge>;
  if (storage.problem) return <Badge variant="danger">⚠ Mal configuré</Badge>;
  if (!storage.reachable) return <Badge variant="danger">⚠ Injoignable</Badge>;
  if (storage.incomplete_count > 0) return <Badge variant="warning">Envois interrompus</Badge>;
  return <Badge variant="success">✓ Opérationnel</Badge>;
}

/** Libellés humains des cibles ("globals" est le dump des rôles/GRANTs de l'instance, pas
 * une base à proprement parler). */
function targetLabel(name: string | null): string {
  if (name === "globals") return "globals (rôles)";
  return name ?? "?";
}

/** Une ligne PAR BASE de l'instance : fraîcheur, dernière sauvegarde complète, rétention.
 * C'est la vue de synthèse ; la table des artefacts, en dessous, en est le détail. */
function DatabasesStatus({
  databases,
  maxCount,
}: {
  databases: DbDatabaseBackups[];
  maxCount: number;
}) {
  return (
    <div className="table-wrap" style={{ marginBottom: 12 }}>
      <table>
        <thead>
          <tr>
            <th>Base</th>
            <th>État</th>
            <th>Dernière sauvegarde complète</th>
            <th>Conservées</th>
          </tr>
        </thead>
        <tbody>
          {databases.map((d) => (
            <tr key={d.name}>
              <td className="mono">{targetLabel(d.name)}</td>
              <td>
                <FreshnessBadge overdue={d.overdue} />
              </td>
              <td>
                {d.last_backup_at ? (
                  <>
                    {formatDateTime(d.last_backup_at)}{" "}
                    <span className="text-muted">
                      ({formatAge(d.last_backup_at)} · {formatBytes(d.last_size_bytes)} chiffrés)
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td className="num">
                {d.count} / {maxCount}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Card title with its « Sauvegarder maintenant » button on the right.
 *
 * The backup is not taken by the API but by the backup service, which claims the request
 * on its next poll (a few seconds): the button therefore keeps reporting the run until the
 * service says it is done, instead of pretending it is over when the request returns. */
function SectionHeader({
  title,
  target,
  lastRun,
  disabled,
}: {
  title: string;
  target: BackupTarget;
  lastRun: BackupRun | null;
  disabled: boolean;
}) {
  const runBackup = useRunBackup();
  // A run this page just queued, or one another admin left in flight — both keep it busy.
  const inFlight = runBackup.isPending || isBackupRunActive(lastRun);

  return (
    <>
      <div className="section-header">
        <h3 className="section-title">{title}</h3>
        <Button
          className="btn-icon"
          variant="primary"
          size="sm"
          disabled={disabled || inFlight}
          onClick={() => runBackup.mutate(target)}
        >
          {/* La flèche plonge en boucle dans le disque tant que la sauvegarde tourne : le bouton
              est grisé, mais il n'est pas figé. */}
          <span className={inFlight ? "tray-icon-busy" : undefined} aria-hidden="true">
            <BackupIcon />
          </span>
          {inFlight ? "Sauvegarde en cours…" : "Sauvegarder maintenant"}
        </Button>
      </div>
      {runBackup.isError ? <ErrorBanner error={runBackup.error} /> : null}
      <LastRunStatus run={lastRun} />
    </>
  );
}

/** Outcome of the last forced backup — and the only trace of a *failed* one, which by
 * definition left nothing in the bucket to show in the table below. */
function LastRunStatus({ run }: { run: BackupRun | null }) {
  if (!run) return null;
  if (run.status === "pending") {
    return (
      <p className="help-text">
        <Badge variant="warning">En attente</Badge> Sauvegarde demandée — le service de sauvegarde
        va la prendre en charge…
      </p>
    );
  }
  if (run.status === "running") {
    return (
      <p className="help-text">
        <Badge variant="warning">En cours</Badge> Sauvegarde en cours (dump ou archive,
        vérification, chiffrement, envoi vers le bucket) — la page se met à jour à la fin.
      </p>
    );
  }
  if (run.status === "failed") {
    return (
      <p className="help-text">
        <Badge variant="danger">Échec</Badge> Sauvegarde forcée du{" "}
        {formatDateTime(run.requested_at)} : {run.message ?? "échec inconnu."}
      </p>
    );
  }
  return (
    <p className="help-text">
      <Badge variant="success">Réussie</Badge> Dernière sauvegarde forcée :{" "}
      {formatDateTime(run.finished_at ?? run.requested_at)}.
    </p>
  );
}

/** The schedule actually in force — the CRON stored in the settings, and when it next
 * fires. Both come from the backend, which reads the same rows as the backup service. */
function Cadence({ cron, nextRunAt }: { cron: string; nextRunAt: string | null }) {
  return (
    <>
      <span className="mono">{cron}</span> <span className="text-muted">(UTC)</span>
      {nextRunAt ? <> · prochaine exécution le {formatDateTime(nextRunAt)}</> : null}
    </>
  );
}

/** Pourquoi l'inventaire est vide : l'état du stockage, expliqué dans la carte concernée. */
function StorageDown({ storage }: { storage: BackupStorageInfo }) {
  if (!storage.configured) {
    return (
      <div className="empty-state">
        Stockage des sauvegardes non configuré (<span className="mono">BACKUP_S3_BUCKET</span>{" "}
        vide) — toléré en développement local. Il n'existe alors <strong>aucune sauvegarde</strong> :
        le bucket S3 est le seul endroit où elles vivent.
      </div>
    );
  }
  if (storage.problem) {
    return (
      <div className="empty-state">
        <strong>Configuration inopérante :</strong> {storage.problem} Aucune sauvegarde ne part
        tant que ce n'est pas corrigé (rien n'est jamais envoyé en clair).
      </div>
    );
  }
  return (
    <div className="empty-state">
      <strong>Bucket injoignable :</strong> <span className="mono">{storage.error}</span>. Aucune
      sauvegarde ne peut être prise ni consultée tant que ça dure.
    </div>
  );
}

/** Le bucket lui-même : où, comment (chiffrement), ce qu'il contient — et les objets
 * étrangers à la disposition, que rien ne touche jamais. */
function StorageSection({ storage }: { storage: BackupStorageInfo }) {
  return (
    <div className="card">
      <div className="card-body">
        <div className="section-header">
          <h3 className="section-title">
            Stockage — bucket S3 <StorageBadge storage={storage} />
          </h3>
        </div>
        {!storage.configured || storage.problem || !storage.reachable ? (
          <StorageDown storage={storage} />
        ) : (
          <>
            <dl className="kv-list" style={{ marginBottom: 12 }}>
              <dt>Bucket</dt>
              <dd>
                <span className="mono">{storage.bucket}</span>
                {storage.prefix ? (
                  <>
                    {" "}
                    · préfixe <span className="mono">{storage.prefix}</span>
                  </>
                ) : null}{" "}
                · <span className="mono">{storage.endpoint_url}</span> · un dossier par base (
                <span className="mono">eticmembers/</span>, <span className="mono">globals/</span>,{" "}
                <span className="mono">media/</span>…)
              </dd>
              <dt>Contenu</dt>
              <dd>
                {storage.artifact_count} sauvegarde{storage.artifact_count > 1 ? "s" : ""} complète
                {storage.artifact_count > 1 ? "s" : ""}
                {storage.incomplete_count > 0 ? (
                  <>
                    {" "}
                    · <strong>{storage.incomplete_count} envoi
                    {storage.incomplete_count > 1 ? "s" : ""} interrompu
                    {storage.incomplete_count > 1 ? "s" : ""}</strong>
                  </>
                ) : null}{" "}
                · {formatBytes(storage.total_size_bytes)} · dernier envoi{" "}
                {formatAge(storage.last_upload_at)}
                {storage.checked_at ? (
                  <span className="text-muted"> · bucket consulté {formatAge(storage.checked_at)}</span>
                ) : null}
              </dd>
              <dt>Chiffrement</dt>
              <dd>
                AES-256-GCM côté client, clé détenue par l'opérateur (
                <span className="mono">BACKUP_S3_ENCRYPTION_KEY</span>, gestionnaire de secrets) :
                l'hébergeur ne voit jamais un octet en clair. Sans la clé, tout est illisible —
                y compris pour nous : ne la perdez pas.
              </dd>
              <dt>Intégrité</dt>
              <dd>
                un artefact est vérifié (<span className="mono">pg_restore --list</span>) avant
                d'être chiffré et envoyé ; son manifeste n'est déposé qu'après relecture de
                l'objet. Un objet sans manifeste est un envoi interrompu — jamais compté, retiré
                au cycle suivant. La restauration re-vérifie tout (sha256, authentification).
              </dd>
              <dt>Restauration</dt>
              <dd>
                depuis le conteneur <span className="mono">backup</span> :{" "}
                <span className="mono">python -m app.maintenance.restore --list</span> puis{" "}
                <span className="mono">--dry-run</span> — voir README « Restauration après
                sinistre ».
              </dd>
            </dl>
            {storage.foreign.length > 0 ? (
              <>
                <p className="help-text">
                  Objets étrangers à la disposition (posés à la main, ancien rangement) — jamais
                  comptés, jamais élagués :
                </p>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Objet</th>
                        <th>Modifié</th>
                        <th>Taille</th>
                      </tr>
                    </thead>
                    <tbody>
                      {storage.foreign.map((o) => (
                        <tr key={o.key}>
                          <td className="mono">{o.key}</td>
                          <td>{formatDateTime(o.last_modified)}</td>
                          <td className="num">{formatBytes(o.size_bytes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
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
  const storage = data.storage;

  return (
    <div className="stack-gap">
      <div className="stat-grid" style={{ marginBottom: 0 }}>
        {/* AGRÉGAT « ETIC Data » : au vert seulement si TOUTES les bases de l'instance
            (découvertes dans le catalogue) et les globals sont à jour dans le bucket. */}
        <div className="stat-tile">
          <div className="stat-label">Bases de données</div>
          <div className="stat-value">
            <FreshnessBadge overdue={db.available ? db.overdue : null} />
          </div>
          <div className="stat-hint">
            {!db.available
              ? "stockage indisponible"
              : db.overdue
                ? "au moins une base en retard"
                : `dernière sauvegarde complète ${formatAge(db.last_backup_at)}`}
          </div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Médias</div>
          <div className="stat-value">
            <FreshnessBadge overdue={media.available ? media.overdue : null} />
          </div>
          <div className="stat-hint">
            {!media.available
              ? "stockage indisponible"
              : `${media.count} archive${media.count > 1 ? "s" : ""} · ${formatBytes(media.total_size_bytes)}`}
          </div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Stockage (bucket S3)</div>
          <div className="stat-value">
            <StorageBadge storage={storage} />
          </div>
          <div className="stat-hint">
            {!storage.configured
              ? "aucune sauvegarde nulle part"
              : storage.problem
                ? "configuration à corriger"
                : !storage.reachable
                  ? "bucket injoignable"
                  : `${storage.artifact_count} sauvegarde${storage.artifact_count > 1 ? "s" : ""} chiffrée${storage.artifact_count > 1 ? "s" : ""} · dernier envoi ${formatAge(storage.last_upload_at)}`}
          </div>
        </div>
      </div>

      {/* Ce que la page décrit : le contenu du bucket, seule copie existante. */}
      <p className="help-text">
        Les sauvegardes ne résident <strong>plus sur ce serveur</strong> : à chaque cycle, le
        service de sauvegarde dumpe chaque base de l'instance ETIC Data (et archive les médias),{" "}
        <strong>vérifie</strong> l'artefact, le <strong>chiffre</strong> et l'envoie dans le bucket
        S3 — la seule copie qui existe, et celle qui survit à la perte du serveur. Cette page est
        l'inventaire du bucket ; la restauration s'y alimente directement.
      </p>

      <div className="card">
        <div className="card-body">
          <SectionHeader
            // « Sauvegarder maintenant » dumpe TOUTE l'instance : chaque base + globals.
            title="Bases de données — instance ETIC Data"
            target="database"
            // Nothing to back up to: the bucket is unusable (see the storage card).
            disabled={!db.available}
            lastRun={db.last_run}
          />
          {!db.available ? (
            <StorageDown storage={storage} />
          ) : (
            <>
              <DatabasesStatus databases={db.databases} maxCount={db.max_count} />
              <dl className="kv-list" style={{ marginBottom: 12 }}>
                <dt>À chaque cycle</dt>
                <dd>
                  un <span className="mono">pg_dump</span> par base + les globals (rôles), chacun
                  vérifié par <span className="mono">pg_restore --list</span>, puis chiffré et
                  envoyé dans son dossier du bucket — rien ne reste sur le serveur
                </dd>
                <dt>Bases supervisées</dt>
                <dd>
                  {db.databases_source === "instance"
                    ? "découvertes dans le catalogue de l'instance à chaque cycle : toute base créée sur ETIC Data est sauvegardée et suivie automatiquement"
                    : db.databases_source === "env"
                      ? "liste fixée par BACKUP_DATABASES"
                      : "instance injoignable : bases connues du bucket"}
                </dd>
                <dt>Cadence / rétention</dt>
                <dd>
                  <Cadence cron={db.cron} nextRunAt={db.next_run_at} /> · {db.max_count}{" "}
                  sauvegardes conservées par base dans le bucket
                </dd>
              </dl>
              {db.count === 0 ? (
                <div className="empty-state">
                  Aucune sauvegarde dans le bucket. La première apparaîtra après le prochain cycle
                  du service backup (immédiat au démarrage d'un déploiement neuf).
                </div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Fichier</th>
                        <th>Base</th>
                        <th>Sauvegardé le</th>
                        <th>Ancienneté</th>
                        <th>Taille (chiffrée)</th>
                        <th>État</th>
                      </tr>
                    </thead>
                    <tbody>
                      {db.backups.map((b) => (
                        <tr key={b.name}>
                          <td className="mono">{b.name}</td>
                          <td className="mono">{targetLabel(b.database)}</td>
                          <td>{formatDateTime(b.taken_at)}</td>
                          <td className="text-muted">{formatAge(b.taken_at)}</td>
                          <td className="num">{formatBytes(b.size_bytes)}</td>
                          <td>
                            <CompletenessBadge complete={b.complete} />
                          </td>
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

      <div className="card">
        <div className="card-body">
          <SectionHeader
            title="Médias (photos & bulletins d'adhésion)"
            target="media"
            disabled={!media.available}
            lastRun={media.last_run}
          />
          {!media.available ? (
            <StorageDown storage={storage} />
          ) : (
            <>
              <dl className="kv-list" style={{ marginBottom: 12 }}>
                <dt>À chaque cycle</dt>
                <dd>
                  purge des fichiers orphelins, puis archive <strong>complète</strong> des médias
                  vivants (<span className="mono">tar.gz</span> chiffré) : chaque archive est un
                  point de restauration à elle seule
                </dd>
                <dt>Cadence / rétention</dt>
                <dd>
                  <Cadence cron={media.cron} nextRunAt={media.next_run_at} /> · {media.max_count}{" "}
                  archives conservées dans le bucket
                </dd>
              </dl>
              {media.archives.length === 0 ? (
                <div className="empty-state">Aucune archive média pour le moment.</div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Archive</th>
                        <th>Sauvegardée le</th>
                        <th>Ancienneté</th>
                        <th>Fichiers</th>
                        <th>Taille (chiffrée)</th>
                        <th>État</th>
                      </tr>
                    </thead>
                    <tbody>
                      {media.archives.map((a) => (
                        <tr key={a.name}>
                          <td className="mono">{a.name}</td>
                          <td>{formatDateTime(a.taken_at)}</td>
                          <td className="text-muted">{formatAge(a.taken_at)}</td>
                          <td className="num">{a.file_count ?? "—"}</td>
                          <td className="num">{formatBytes(a.size_bytes)}</td>
                          <td>
                            <CompletenessBadge complete={a.complete} />
                          </td>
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

      <StorageSection storage={storage} />
    </div>
  );
}
