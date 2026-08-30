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
} from "../../types/api";

/*
 * La page décrit UNE chaîne, en deux temps, pour chaque cible (bases, médias) :
 *   1. le volume local — copie de travail, vérifiée, sur le MÊME hôte que les données ;
 *   2. le bucket S3 — copie durable, chiffrée, hors site : la seule qui survive à l'hôte.
 * Chaque artefact n'apparaît donc qu'UNE fois, avec sa colonne « Hors site » ; la section
 * « Copie hors site » ne répète rien : elle décrit le bucket et ne liste que ce qui n'existe
 * plus que là-bas. Tous les états sont calculés par le backend — la page n'infère rien.
 */

function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <Badge>Aucune sauvegarde</Badge>;
  if (overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  return <Badge variant="success">✓ À jour</Badge>;
}

/** Synthèse hors site d'une cible (base, globals, média) : son dernier artefact valide
 * a-t-il sa copie complète dans le bucket ? */
function OffsiteSyncBadge({
  inSync,
  overdue,
}: {
  inSync: boolean | null | undefined;
  overdue: boolean | null | undefined;
}) {
  if (inSync === null || inSync === undefined) return <Badge>—</Badge>;
  if (inSync) return <Badge variant="success">✓ Copié</Badge>;
  if (overdue) return <Badge variant="danger">⚠ En retard</Badge>;
  return <Badge variant="warning">En attente</Badge>;
}

/** Statut hors site d'UN artefact (colonne « Hors site » des tables). */
function ArtifactOffsiteBadge({ status }: { status: string | null | undefined }) {
  if (status === "copied") return <Badge variant="success">✓ Copié</Badge>;
  if (status === "incomplete") {
    return (
      <span
        className="badge badge-danger"
        title="Objet présent mais sans manifeste ou de mauvaise taille : envoi interrompu, renvoyé au prochain cycle."
      >
        Incomplet
      </span>
    );
  }
  if (status === "absent") {
    return (
      <span
        className="badge badge-warning"
        title="Pas encore dans le bucket : envoi au prochain cycle (ou en échec — voir les incidents)."
      >
        Non copié
      </span>
    );
  }
  return <span className="text-muted">—</span>;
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

/** Libellés humains des cibles ("globals" est le dump des rôles/GRANTs de l'instance, pas
 * une base à proprement parler ; "media" est la cible des snapshots). */
function targetLabel(name: string | null): string {
  if (name === "globals") return "globals (rôles)";
  if (name === "media") return "média (snapshots)";
  return name ?? "?";
}

/** Une ligne PAR BASE de l'instance, avec ses DEUX états : fraîcheur locale et copie hors
 * site. C'est la vue de synthèse ; la table des fichiers, en dessous, en est le détail. */
function DatabasesStatus({ databases }: { databases: DbDatabaseBackups[] }) {
  return (
    <div className="table-wrap" style={{ marginBottom: 12 }}>
      <table>
        <thead>
          <tr>
            <th>Base</th>
            <th>Volume local</th>
            <th>Dernière sauvegarde valide</th>
            <th>Hors site (S3)</th>
            <th>Conservés (local / bucket)</th>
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
                      ({formatAge(d.last_backup_at)} · {formatBytes(d.last_size_bytes)})
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </td>
              <td>
                <OffsiteSyncBadge inSync={d.offsite_in_sync} overdue={d.offsite_overdue} />
              </td>
              <td className="num">
                {d.count} / {d.offsite_count ?? "—"}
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
        <Badge variant="warning">En cours</Badge> Sauvegarde en cours (dump, vérification, puis
        envoi chiffré vers le bucket) — la page se met à jour à la fin.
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
  /** Sa copie dans le bucket : "copied" | "incomplete" | "absent" | null (bucket non consultable). */
  offsite: string | null;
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
            <th>Hors site</th>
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
                    <span
                      className="badge badge-danger"
                      title="Artefact corrompu, tronqué ou jamais vérifié : il ne restaurera rien, et ne sera jamais envoyé hors site."
                    >
                      illisible
                    </span>
                  )}
                </span>
              </td>
              {withDatabase && <td className="mono">{targetLabel(r.database ?? null)}</td>}
              <td>{formatDateTime(r.created_at)}</td>
              <td className="text-muted">{formatAge(r.created_at)}</td>
              <td className="num">{formatBytes(r.size_bytes)}</td>
              <td>
                <ArtifactOffsiteBadge status={r.offsite} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Le bucket lui-même : où, comment (chiffrement), et ce qui n'existe plus QUE là-bas. Les
 * artefacts du volume portent déjà leur statut hors site dans leur propre table : ils ne
 * sont pas répétés ici. */
function OffsiteSection({ offsite }: { offsite: OffsiteBackupsInfo }) {
  return (
    <div className="card">
      <div className="card-body">
        <div className="section-header">
          <h3 className="section-title">
            Copie hors site — bucket S3 <OffsiteStatusBadge offsite={offsite} />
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
                · <span className="mono">{offsite.endpoint_url}</span> · un dossier par base (
                <span className="mono">eticmembers/</span>, <span className="mono">globals/</span>,{" "}
                <span className="mono">media/</span>…)
              </dd>
              <dt>Contenu</dt>
              <dd>
                {offsite.object_count} artefact{offsite.object_count > 1 ? "s" : ""} chiffré
                {offsite.object_count > 1 ? "s" : ""} · {formatBytes(offsite.total_size_bytes)} ·
                dernier envoi {formatAge(offsite.last_upload_at)}
                {offsite.checked_at ? (
                  <span className="text-muted"> · bucket consulté {formatAge(offsite.checked_at)}</span>
                ) : null}
              </dd>
              <dt>Chiffrement</dt>
              <dd>
                AES-256-GCM côté client, clé détenue par l'opérateur (
                <span className="mono">BACKUP_S3_ENCRYPTION_KEY</span>) : l'hébergeur ne voit jamais un
                octet en clair. Sans la clé, le bucket est illisible — y compris pour nous.
              </dd>
              <dt>Cycle</dt>
              <dd>
                Après chaque sauvegarde, tout artefact vérifié du volume qui manque au bucket y est
                envoyé (un envoi raté est retenté au cycle suivant) ; le bucket est ensuite élagué à la
                même rétention que le volume, seulement si aucun envoi n'a échoué.
              </dd>
            </dl>
            {offsite.bucket_only.length > 0 ? (
              <>
                <p className="help-text">
                  Objets présents <strong>uniquement</strong> dans le bucket (plus sur le volume) :
                </p>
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
                      {offsite.bucket_only.map((o) => (
                        <tr key={o.key}>
                          <td className="mono">
                            <span className="inline-flex">
                              {o.key}
                              {!o.has_manifest && (
                                <span
                                  className="badge badge-danger"
                                  title="Objet sans manifeste : envoi interrompu. Ne comptez pas dessus."
                                >
                                  incomplet
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="mono">{targetLabel(o.target)}</td>
                          <td>{formatDateTime(o.last_modified)}</td>
                          <td className="text-muted">{formatAge(o.last_modified)}</td>
                          <td className="num">{formatBytes(o.size_bytes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="help-text">
                Le bucket ne contient rien que le volume n'ait aussi : chaque artefact listé plus
                haut porte l'état de sa copie dans la colonne « Hors site ».
              </p>
            )}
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
  const offsite = data.offsite;

  return (
    <div className="stack-gap">
      <div className="stat-grid" style={{ marginBottom: 0 }}>
        {/* AGRÉGAT « ETIC Data » : au vert seulement si TOUTES les bases de l'instance
            (découvertes dans le catalogue) et les globals sont à jour sur le volume. */}
        <div className="stat-tile">
          <div className="stat-label">Bases — volume local</div>
          <div className="stat-value">
            <FreshnessBadge overdue={db.available ? db.overdue : null} />
          </div>
          <div className="stat-hint">
            {db.available && db.overdue
              ? "au moins une base en retard"
              : `dernier dump valide ${formatAge(db.last_backup_at)}`}
          </div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Médias — volume local</div>
          <div className="stat-value">
            <FreshnessBadge overdue={media.available ? media.overdue : null} />
          </div>
          <div className="stat-hint">
            {media.available
              ? `${media.snapshots.length} snapshot${media.snapshots.length > 1 ? "s" : ""} · ${formatBytes(media.real_disk_usage_bytes)} occupés`
              : "volume non monté"}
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
                    : `${offsite.object_count} artefact${offsite.object_count > 1 ? "s" : ""} chiffré${offsite.object_count > 1 ? "s" : ""} · dernier envoi ${formatAge(offsite.last_upload_at)}`}
          </div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Espace disque libre</div>
          <div className="stat-value">{formatBytes(data.disk.free_bytes)}</div>
          <div className="stat-hint">sur {formatBytes(data.disk.total_bytes)}</div>
        </div>
      </div>

      {/* Ce que la page décrit : une chaîne en deux temps, pour chaque cible. */}
      <p className="help-text">
        Chaque sauvegarde est d'abord écrite et <strong>vérifiée</strong> sur le volume local (copie de
        travail, sur le même hôte que les données), puis <strong>chiffrée</strong> et envoyée dans le
        bucket S3 (copie durable, hors site — la seule qui survive à la perte du serveur). Les deux
        états sont affichés côte à côte ; la restauration se fait depuis le volume, ou depuis le bucket
        si l'hôte est perdu.
      </p>

      <div className="card">
        <div className="card-body">
          <SectionHeader
            // « Sauvegarder maintenant » dumpe TOUTE l'instance : chaque base + globals.
            title="Bases de données — instance ETIC Data"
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
                <dt>À chaque cycle</dt>
                <dd>
                  un <span className="mono">pg_dump</span> par base + les globals (rôles), chacun
                  vérifié par <span className="mono">pg_restore --list</span> avant d'être conservé,
                  puis envoyé chiffré dans son dossier du bucket
                </dd>
                <dt>Bases supervisées</dt>
                <dd>
                  {db.databases_source === "instance"
                    ? "découvertes dans le catalogue de l'instance à chaque cycle : toute base créée sur ETIC Data est dumpée et suivie automatiquement"
                    : db.databases_source === "env"
                      ? "liste fixée par BACKUP_DATABASES"
                      : "instance injoignable : bases connues du volume de sauvegardes"}
                </dd>
                <dt>Cadence / rétention</dt>
                <dd>
                  <Cadence cron={db.cron} nextRunAt={db.next_run_at} /> · {db.max_count} dumps
                  conservés par base, sur le volume comme dans le bucket
                </dd>
                <dt>Volume local</dt>
                <dd>
                  <span className="mono">{db.directory}</span> · {db.count} fichier
                  {db.count > 1 ? "s" : ""} · {formatBytes(db.total_size_bytes)}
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
                  offsite: b.offsite,
                }))}
              />
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <SectionHeader
            title="Médias (photos & bulletins d'adhésion)"
            target="media"
            lastRun={media.last_run}
            disabled={!media.available}
          />
          {!media.available ? (
            <div className="empty-state">
              Volume de sauvegardes média non monté ({media.directory}) — normal en environnement
              de développement local.
            </div>
          ) : (
            <>
              <dl className="kv-list" style={{ marginBottom: 12 }}>
                <dt>À chaque cycle</dt>
                <dd>
                  purge des fichiers orphelins, miroir complet des médias vivants, puis snapshot daté ;
                  chaque snapshot part ensuite dans le bucket sous forme d'archive chiffrée complète
                </dd>
                <dt>Miroir (copie de référence)</dt>
                <dd>
                  {media.mirror_file_count} fichier{media.mirror_file_count > 1 ? "s" : ""} ·{" "}
                  {formatBytes(media.mirror_size_bytes)} · mis à jour{" "}
                  {formatAge(media.mirror_updated_at)}
                  <span className="text-muted">
                    {" "}
                    — redondance, jamais un point de restauration : on restaure depuis un snapshot
                  </span>
                </dd>
                <dt>Hors site</dt>
                <dd>
                  <OffsiteSyncBadge inSync={media.offsite_in_sync} overdue={media.offsite_overdue} />{" "}
                  {media.offsite_count !== null && media.offsite_count !== undefined
                    ? `${media.offsite_count} archive${media.offsite_count > 1 ? "s" : ""} dans le bucket`
                    : "bucket non consultable"}
                </dd>
                <dt>Cadence / rétention</dt>
                <dd>
                  <Cadence cron={media.cron} nextRunAt={media.next_run_at} /> ·{" "}
                  {media.max_snapshots} snapshots conservés, sur le volume comme dans le bucket
                </dd>
                <dt>Volume local</dt>
                <dd>
                  <span className="mono">{media.directory}</span> ·{" "}
                  {formatBytes(media.real_disk_usage_bytes)} réellement occupés{" "}
                  <span className="text-muted">
                    (les snapshots partagent les fichiers inchangés avec le miroir ; dans le bucket,
                    chaque archive est complète)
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
                    offsite: s.offsite,
                  }))}
                />
              )}
            </>
          )}
        </div>
      </div>

      <OffsiteSection offsite={offsite} />
    </div>
  );
}
