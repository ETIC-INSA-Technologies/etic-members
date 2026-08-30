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
  BackupTarget,
  DbDatabaseBackups,
  OffsiteBackupsInfo,
  OffsiteTarget,
} from "../../types/api";

function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <Badge>Aucune sauvegarde</Badge>;
  if (overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  return <Badge variant="success">✓ À jour</Badge>;
}

/** Libellés humains des « bases » supervisées ("globals" est le dump des rôles/GRANTs de
 * l'instance, pas une base à proprement parler ; "media" est la cible des snapshots). */
function databaseLabel(name: string | null): string {
  if (name === "globals") return "globals (rôles)";
  if (name === "media") return "média (snapshots)";
  return name ?? "?";
}

/** État de la copie hors site d'UNE cible, tel que le backend le tranche : l'artefact
 * local le plus récent a-t-il sa copie complète (objet chiffré + manifeste) dans le
 * bucket ? « En retard » = il l'attend depuis plus longtemps que la tolérance. */
function OffsiteSyncBadge({ target }: { target: OffsiteTarget }) {
  if (target.in_sync === null) return <Badge>Rien à copier</Badge>;
  if (target.in_sync) return <Badge variant="success">✓ Copié</Badge>;
  if (target.overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  return <Badge variant="warning">Envoi en attente</Badge>;
}

/** Badge d'ensemble de la copie hors site (tuile en tête de page + en-tête de carte). */
function OffsiteStatusBadge({ offsite }: { offsite: OffsiteBackupsInfo }) {
  if (!offsite.enabled) return <Badge>Désactivée</Badge>;
  if (offsite.problem) return <Badge variant="danger">⚠ Mal configurée</Badge>;
  if (!offsite.reachable) return <Badge variant="danger">⚠ Injoignable</Badge>;
  if (offsite.overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  if (offsite.overdue === null) return <Badge>Rien à copier</Badge>;
  return <Badge variant="success">✓ À jour</Badge>;
}

/** La copie hors site : ce qui survit à la perte de l'hôte. Tout est calculé par le
 * backend (présence, manifeste, taille chiffrée attendue) — la page ne fait qu'afficher. */
function OffsiteSection({ offsite }: { offsite: OffsiteBackupsInfo }) {
  return (
    <div className="card">
      <div className="card-body">
        <div className="section-header">
          <h3 className="section-title">
            Copie hors site — Object Storage S3 (OVH) <OffsiteStatusBadge offsite={offsite} />
          </h3>
        </div>
        {!offsite.enabled ? (
          <div className="empty-state">
            Copie hors site désactivée (<span className="mono">BACKUP_S3_BUCKET</span> vide) — normal
            en environnement de développement local. En production, les sauvegardes résident alors
            sur le même hôte que les données : perdre l'hôte, c'est tout perdre.
          </div>
        ) : offsite.problem ? (
          <div className="empty-state">
            <strong>Configuration inopérante :</strong> {offsite.problem} Aucun artefact ne quitte
            l'hôte tant que ce n'est pas corrigé.
          </div>
        ) : !offsite.reachable ? (
          <div className="empty-state">
            <strong>Bucket injoignable :</strong> <span className="mono">{offsite.error}</span>. Les
            sauvegardes locales continuent, mais plus aucune copie ne quitte l'hôte.
          </div>
        ) : (
          <>
            <dl className="kv-list" style={{ marginBottom: 12 }}>
              <dt>Bucket</dt>
              <dd>
                <span className="mono">{offsite.bucket}</span>
                {offsite.prefix ? (
                  <>
                    {" "}
                    · préfixe <span className="mono">{offsite.prefix}</span>
                  </>
                ) : null}{" "}
                · <span className="mono">{offsite.endpoint_url}</span>
              </dd>
              <dt>Contenu</dt>
              <dd>
                {offsite.object_count} artefact{offsite.object_count > 1 ? "s" : ""} ·{" "}
                {formatBytes(offsite.total_size_bytes)} · dernier envoi{" "}
                {formatAge(offsite.last_upload_at)}
              </dd>
              <dt>Chiffrement</dt>
              <dd>
                AES-256-GCM côté client, clé détenue par l'opérateur (
                <span className="mono">BACKUP_S3_ENCRYPTION_KEY</span>) — l'hébergeur ne voit jamais
                un octet en clair. Même rétention que les volumes locaux.
              </dd>
            </dl>
            <div className="table-wrap" style={{ marginBottom: 12 }}>
              <table>
                <thead>
                  <tr>
                    <th>Cible</th>
                    <th>État</th>
                    <th>Dernier artefact local</th>
                    <th>Dernier envoi</th>
                    <th>Copies</th>
                    <th>Taille (chiffrée)</th>
                  </tr>
                </thead>
                <tbody>
                  {offsite.targets.map((t) => (
                    <tr key={t.name}>
                      <td className="mono">{databaseLabel(t.name)}</td>
                      <td>
                        <OffsiteSyncBadge target={t} />
                      </td>
                      <td className="mono">{t.local_newest ?? "—"}</td>
                      <td>
                        {t.last_upload_at ? (
                          <>
                            {formatDateTime(t.last_upload_at)}{" "}
                            <span className="text-muted">({formatAge(t.last_upload_at)})</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="num">{t.count}</td>
                      <td className="num">{formatBytes(t.total_size_bytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {offsite.objects.length === 0 ? (
              <div className="empty-state">
                Aucun artefact dans le bucket pour le moment : la première copie part à la fin du
                prochain cycle de sauvegarde (ou dès le démarrage des services, en rattrapage).
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Objet</th>
                      <th>Cible</th>
                      <th>Envoyé</th>
                      <th>Ancienneté</th>
                      <th>Taille (chiffrée)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {offsite.objects.map((o) => (
                      <tr key={o.key}>
                        <td className="mono">
                          <span className="inline-flex">
                            {o.key}
                            {/* Le manifeste est déposé APRÈS l'objet : son absence signe un
                                envoi interrompu — l'objet existe, mais ce n'est pas une copie. */}
                            {!o.has_manifest && (
                              <span
                                className="badge badge-danger"
                                title="Objet sans manifeste : envoi interrompu, renvoyé au prochain cycle. Ne comptez pas dessus."
                              >
                                incomplet
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="mono">{databaseLabel(o.target)}</td>
                        <td>{formatDateTime(o.last_modified)}</td>
                        <td className="text-muted">{formatAge(o.last_modified)}</td>
                        <td className="num">{formatBytes(o.size_bytes)}</td>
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
  );
}

/** Vue PAR BASE de l'instance ETIC Data : chaque base (et les globals) avec sa propre
 * fraîcheur — l'agrégat, lui, vit dans la tuile « Instance ETIC Data » en tête de page.
 * C'est le backend qui calcule tout (statut par base ET agrégat) : le front n'infère rien. */
function DatabasesStatus({ databases }: { databases: DbDatabaseBackups[] }) {
  return (
    <div className="table-wrap" style={{ marginBottom: 12 }}>
      <table>
        <thead>
          <tr>
            <th>Base</th>
            <th>État</th>
            <th>Dernière sauvegarde valide</th>
            <th>Dernier artefact</th>
            <th>Conservés</th>
          </tr>
        </thead>
        <tbody>
          {databases.map((d) => (
            <tr key={d.name}>
              <td className="mono">{databaseLabel(d.name)}</td>
              <td>
                <FreshnessBadge overdue={d.overdue} />
              </td>
              <td>
                {d.last_backup_at ? (
                  <>
                    {formatDateTime(d.last_backup_at)}{" "}
                    <span className="text-muted">({formatAge(d.last_backup_at)})</span>
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td className="num">{formatBytes(d.last_size_bytes)}</td>
              <td className="num">{d.count}</td>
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
 * definition left nothing on the volume to show in the table below. */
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
        <Badge variant="warning">En cours</Badge> Sauvegarde en cours — la page se met à jour à la
        fin.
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
  /** Artefact corrompu : vérification d'intégrité en échec (manifeste absent/discordant).
   * Absent pour les snapshots média, dont l'intégrité ne se vérifie pas de cette façon. */
  invalid?: boolean;
  /** Base de l'instance couverte par l'artefact ("globals" = rôles). */
  database?: string | null;
}

/** Shared table for both backup lists (DB dumps and media snapshots) so they render
 * with the same columns and styling. `nameLabel`/`sizeLabel` cover the wording that
 * legitimately differs between the two. */
function BackupTable({
  nameLabel,
  sizeLabel = "Taille",
  withDatabase = false,
  rows,
}: {
  nameLabel: string;
  sizeLabel?: string;
  /** Afficher la colonne « Base » (liste des dumps de l'instance ETIC Data). */
  withDatabase?: boolean;
  rows: BackupRow[];
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>{nameLabel}</th>
            {withDatabase && <th>Base</th>}
            <th>Date</th>
            <th>Ancienneté</th>
            <th>{sizeLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="mono">
                <span className="inline-flex">
                  {r.name}
                  {/* Un dump tronqué est non vide, d'horodatage frais : rien ne le distingue
                      dans cette liste. Sans ce marqueur, l'exploitant voit « en retard »
                      sans savoir DEPUIS QUEL fichier il peut restaurer. */}
                  {r.invalid && (
                    <span className="badge badge-danger" title="Artefact corrompu, tronqué ou jamais vérifié : il ne restaurera rien. Ne comptez pas dessus.">
                      illisible
                    </span>
                  )}
                </span>
              </td>
              {withDatabase && (
                <td className="mono">{databaseLabel(r.database ?? null)}</td>
              )}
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
  const offsite = data.offsite;

  return (
    <div className="stack-gap">
      <div className="stat-grid" style={{ marginBottom: 0 }}>
        {/* AGRÉGAT « ETIC Data » : au vert seulement si TOUTES les bases de l'instance
            (eticmembers, eticdocs, globals) sont à jour — c'est le backend qui tranche. */}
        <div className="stat-tile">
          <div className="stat-label">Instance ETIC Data</div>
          <div className="stat-value">
            <FreshnessBadge overdue={db.available ? db.overdue : null} />
          </div>
          <div className="stat-hint">
            {db.available && db.overdue
              ? "au moins une base en retard"
              : formatAge(db.last_backup_at)}
          </div>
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
        {/* COPIE HORS SITE : la seule qui survive à la perte de l'hôte. Au vert seulement si
            chaque cible (bases, globals, média) a sa copie complète dans le bucket. */}
        <div className="stat-tile">
          <div className="stat-label">Copie hors site (S3)</div>
          <div className="stat-value">
            <OffsiteStatusBadge offsite={offsite} />
          </div>
          <div className="stat-hint">
            {!offsite.enabled
              ? "aucune copie hors de l'hôte"
              : offsite.problem
                ? "configuration à corriger"
                : !offsite.reachable
                  ? "bucket injoignable"
                  : offsite.overdue
                    ? "au moins une cible en attente"
                    : `${offsite.object_count} artefact${offsite.object_count > 1 ? "s" : ""} chiffré${offsite.object_count > 1 ? "s" : ""} · ${formatAge(offsite.last_upload_at)}`}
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
          <SectionHeader
            // « Sauvegarder maintenant » dumpe TOUTE l'instance : chaque base + globals.
            title="Bases de données — instance ETIC Data (pg_dump par base)"
            target="database"
            lastRun={db.last_run}
            // Nothing to back up to: the volume is not mounted (local dev).
            disabled={!db.available}
          />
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
              <DatabasesStatus databases={db.databases} />
              <dl className="kv-list" style={{ marginBottom: 12 }}>
                <dt>Cadence / rétention</dt>
                <dd>
                  <Cadence cron={db.cron} nextRunAt={db.next_run_at} /> · {db.max_count} sauvegardes
                  conservées par base
                </dd>
                <dt>Bases supervisées</dt>
                <dd>
                  {db.databases_source === "instance"
                    ? "découvertes dans le catalogue de l'instance à chaque cycle (toute base créée sur ETIC Data est dumpée et suivie automatiquement)"
                    : db.databases_source === "env"
                      ? "liste fixée par BACKUP_DATABASES"
                      : "instance injoignable : bases connues du volume de sauvegardes"}
                </dd>
                <dt>Répertoire</dt>
                <dd>
                  <span className="mono">{db.directory}</span>
                </dd>
              </dl>
              <BackupTable
                nameLabel="Fichier"
                withDatabase
                rows={db.backups.map((b) => ({
                  key: b.filename,
                  name: b.filename,
                  created_at: b.created_at,
                  size_bytes: b.size_bytes,
                  invalid: !b.valid,
                  database: b.database,
                }))}
              />
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <SectionHeader
            title="Media (photos & PDF d'adhésion)"
            target="media"
            lastRun={media.last_run}
            disabled={!media.available}
          />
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

      <OffsiteSection offsite={offsite} />

      {/* La somme des tailles logiques dépasse l'espace réellement occupé : sans cette note,
          l'écart passe pour un bug. */}
      <div className="page-footnote">
        La taille logique dépasse l'espace réellement occupé : les snapshots partagent chaque
        fichier inchangé, stocké une seule fois.
      </div>
    </div>
  );
}
