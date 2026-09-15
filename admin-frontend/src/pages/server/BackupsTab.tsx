import type { ComponentType, ReactNode } from "react";
import { Link } from "react-router-dom";
import { isBackupRunActive, useBackups, useRunBackup } from "../../hooks/useSystem";
import { useAuth } from "../../auth/AuthContext";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { AlertIcon, BackupIcon, CheckIcon, CloseIcon } from "../../components/Icons";
import type { IconProps } from "../../components/Icons";
import { ErrorBanner } from "../../components/ErrorBanner";
import { EmptyState } from "../../components/EmptyState";
import { describeCron, formatAgeRough, formatBytes, formatCountdown } from "./format";
import { formatDate, formatDateTime } from "../../utils/date";
import type {
  BackupRun,
  BackupStorageInfo,
  BackupsOverview,
  DbBackupsInfo,
  DbDatabaseBackups,
  MediaBackupsInfo,
} from "../../types/api";
import { SkeletonCard } from "../../components/Skeleton";

/*
 * Cette page répond, dans cet ordre, aux trois seules questions qu'un administrateur se pose
 * en l'ouvrant : « est-ce que tout est sauvegardé ? » (le panneau de verdict), « de quand
 * datent les copies et jusqu'où puis-je remonter ? » (les deux cartes), « où sont-elles et
 * comment on restaure ? » (la carte stockage). Tout le reste — l'inventaire fichier par
 * fichier, les réglages du bucket — vit derrière un repli : consultable, hors du chemin.
 * Tous les états sont calculés par le backend ; la page n'infère rien.
 */

type Level = "ok" | "warn" | "down";

const LEVEL_ICON: Record<Level, ComponentType<IconProps>> = {
  ok: CheckIcon,
  warn: AlertIcon,
  down: CloseIcon,
};

/** Fraîcheur d'une cible (base ou médias), telle que le backend l'a tranchée. */
function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <Badge>Aucune sauvegarde</Badge>;
  if (overdue) return <Badge variant="danger">En retard</Badge>;
  return <Badge variant="success">À jour</Badge>;
}

/** Fraîcheur d'une carte entière : sans stockage joignable, l'état n'est pas « aucune
 * sauvegarde » mais « on n'en sait rien » — la carte le dit ainsi plutôt que d'affirmer. */
function CardBadge({ available, overdue }: { available: boolean; overdue: boolean | null }) {
  if (!available) return <Badge variant="danger">Indisponible</Badge>;
  return <FreshnessBadge overdue={overdue} />;
}

/** État d'UN artefact du bucket : complet (manifeste déposé après vérification) ou envoi
 * interrompu — non vide, daté de frais, mais qui ne restaurera rien. */
function CompletenessBadge({ complete }: { complete: boolean }) {
  if (complete) return <Badge variant="success">Complète</Badge>;
  return (
    <Badge
      variant="warning"
      title="Objet présent sans son manifeste : l'envoi a été interrompu. Cet artefact ne restaurera rien ; le prochain cycle réussi le retire."
    >
      Envoi interrompu
    </Badge>
  );
}

/** Badge d'ensemble du stockage. */
function StorageBadge({ storage }: { storage: BackupStorageInfo }) {
  if (!storage.configured) return <Badge variant="danger">Non configuré</Badge>;
  if (storage.problem) return <Badge variant="danger">À corriger</Badge>;
  if (!storage.reachable) return <Badge variant="danger">Injoignable</Badge>;
  return <Badge variant="success">Opérationnel</Badge>;
}

/** Libellé humain d'une cible : « globals » est le dump des rôles et des accès de
 * l'instance, pas une base de données. */
function targetLabel(name: string | null): ReactNode {
  if (name === "globals") {
    return (
      <>
        <span className="mono">globals</span>{" "}
        <span className="text-muted">(rôles &amp; accès)</span>
      </>
    );
  }
  return <span className="mono">{name ?? "?"}</span>;
}

/** Repli standard : le titre porte le compte, le contenu n'existe qu'à l'ouverture. */
function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="disclosure">
      <summary>{summary}</summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

/** La plus ancienne copie exploitable : c'est elle qui dit jusqu'où on peut remonter. */
function oldestComplete(items: { taken_at: string; complete: boolean }[]): string | null {
  const dates = items.filter((i) => i.complete).map((i) => i.taken_at);
  if (dates.length === 0) return null;
  return dates.reduce((a, b) => (a < b ? a : b));
}

/** Cadence et prochaine exécution, en clair. Le CRON est interprété en UTC ; la prochaine
 * exécution, elle, est un instant absolu — affiché à l'heure du lecteur. */
function Cadence({ cron, nextRunAt }: { cron: string; nextRunAt: string | null }) {
  const human = describeCron(cron);
  return (
    <>
      {human ? (
        <>
          {human} <span className="text-muted">UTC</span>
        </>
      ) : (
        <span className="mono">{cron}</span>
      )}
      {nextRunAt ? (
        <span className="text-muted"> · prochaine le {formatDateTime(nextRunAt)}</span>
      ) : null}
    </>
  );
}

/* --- Panneau de verdict ------------------------------------------------------------- */

interface Verdict {
  level: Level;
  title: string;
  detail: ReactNode;
}

/** Le seul état que la page affirme d'elle-même, et il n'est qu'une lecture des états rendus
 * par le backend : le pire des trois (stockage, bases, médias) l'emporte. */
function buildVerdict(data: BackupsOverview): Verdict {
  const { storage, database: db, media } = data;

  if (!storage.configured) {
    return {
      level: "down",
      title: "Sauvegardes non configurées",
      detail: (
        <>
          Aucune sauvegarde n'est prise ni conservée. Renseignez le stockage (
          <span className="mono">BACKUP_S3_BUCKET</span>) — normal sur un poste de
          développement, à corriger sans délai en production.
        </>
      ),
    };
  }
  if (storage.problem) {
    return { level: "down", title: "Sauvegardes à l'arrêt", detail: storage.problem };
  }
  if (!storage.reachable) {
    return {
      level: "down",
      title: "Stockage injoignable",
      detail: (
        <>
          Plus rien n'est sauvegardé ni consultable tant que ça dure :{" "}
          <span className="mono">{storage.error}</span>
        </>
      ),
    };
  }

  const late = db.databases.filter((d) => d.overdue).map((d) => d.name);
  if (media.overdue) late.push("médias");

  if (!db.last_backup_at && !media.last_backup_at) {
    return {
      level: "warn",
      title: "Aucune sauvegarde pour le moment",
      detail: "La première partira au prochain cycle du service de sauvegarde.",
    };
  }
  if (late.length > 0) {
    return {
      level: "warn",
      title: late.length === 1 ? "Une sauvegarde en retard" : `${late.length} sauvegardes en retard`,
      detail: <>En retard : {late.join(", ")}. Lancez une sauvegarde maintenant.</>,
    };
  }

  const lastAt = [db.last_backup_at, media.last_backup_at]
    .filter((v): v is string => Boolean(v))
    .reduce((a, b) => (a > b ? a : b));
  const nextAt = [db.next_run_at, media.next_run_at]
    .filter((v): v is string => Boolean(v))
    .sort()[0];
  const countdown = formatCountdown(nextAt);

  return {
    level: "ok",
    title: "Tout est sauvegardé",
    detail: (
      <>
        Dernière sauvegarde {formatAgeRough(lastAt)}
        {countdown ? ` · prochaine ${countdown}` : null}
        {storage.incomplete_count > 0
          ? ` · ${storage.incomplete_count} envoi${storage.incomplete_count > 1 ? "s" : ""} interrompu${storage.incomplete_count > 1 ? "s" : ""}, nettoyé${storage.incomplete_count > 1 ? "s" : ""} au prochain cycle`
          : null}
      </>
    ),
  };
}

/** Le verdict, et l'unique action de la page : « Sauvegarder maintenant » lance les deux
 * cibles (toutes les bases + les médias), parce que c'est ce qu'on veut avant une manœuvre
 * risquée. L'exécution appartient au service de sauvegarde, qui prend la demande à son
 * prochain passage : le bouton reste occupé jusqu'à ce que le service dise avoir fini. */
function StatusPanel({ data }: { data: BackupsOverview }) {
  const verdict = buildVerdict(data);
  const runDb = useRunBackup();
  const runMedia = useRunBackup();

  const lastRuns = [data.database.last_run, data.media.last_run];
  const inFlight =
    runDb.isPending || runMedia.isPending || lastRuns.some((r) => isBackupRunActive(r));
  const usable = data.database.available || data.media.available;
  const error = runDb.error ?? runMedia.error;

  const LevelIcon = LEVEL_ICON[verdict.level];

  return (
    <div>
      <div className={`status-panel is-${verdict.level}`}>
        <span className="status-panel-mark" aria-hidden="true">
          <LevelIcon size={18} />
        </span>
        <div className="status-panel-body">
          <p className="status-panel-title">{verdict.title}</p>
          <p className="status-panel-detail">{verdict.detail}</p>
        </div>
        <Button
          className="btn-icon"
          variant="primary"
          disabled={!usable || inFlight}
          onClick={() => {
            runDb.mutate("database");
            runMedia.mutate("media");
          }}
        >
          {/* La flèche plonge en boucle dans le disque tant que la sauvegarde tourne : le
              bouton est grisé, mais il n'est pas figé. */}
          <span className={inFlight ? "tray-icon-busy" : undefined} aria-hidden="true">
            <BackupIcon />
          </span>
          {inFlight ? "Sauvegarde en cours…" : "Sauvegarder maintenant"}
        </Button>
      </div>
      {error ? <ErrorBanner error={error} /> : null}
      <RunOutcome runs={lastRuns} />
    </div>
  );
}

/** Suite d'une sauvegarde forcée — et seule trace d'un échec, qui par définition n'a rien
 * laissé dans le bucket à montrer dans les tableaux. */
function RunOutcome({ runs }: { runs: (BackupRun | null)[] }) {
  const active = runs.filter((r) => isBackupRunActive(r));
  if (active.length > 0) {
    return (
      <p className="help-text">
        {active.every((r) => r?.status === "pending")
          ? "Demande transmise au service de sauvegarde…"
          : "Dump, vérification, chiffrement puis envoi en cours — la page se met à jour à la fin."}
      </p>
    );
  }
  const failed = runs.filter((r): r is BackupRun => r?.status === "failed");
  if (failed.length > 0) {
    return (
      <>
        {failed.map((run) => (
          <p key={run.id} className="help-text">
            <Badge variant="danger">Échec</Badge> Sauvegarde{" "}
            {run.target === "media" ? "des médias" : "des bases"} lancée le{" "}
            {formatDateTime(run.requested_at)} : {run.message ?? "échec inconnu."}
          </p>
        ))}
      </>
    );
  }
  return null;
}

/* --- Cartes ------------------------------------------------------------------------- */

/** Pourquoi une carte est vide : l'état du stockage, dit là où on le constate. */
function StorageDown({ storage }: { storage: BackupStorageInfo }) {
  if (!storage.configured) {
    return (
      <EmptyState
        title="Aucun stockage de sauvegarde configuré"
        description={
          <>
            La variable <span className="mono">BACKUP_S3_BUCKET</span> est vide : il n'existe donc
            aucune sauvegarde.
          </>
        }
      />
    );
  }
  if (storage.problem) {
    return <EmptyState title="Stockage de sauvegarde indisponible" description={storage.problem} />;
  }
  return (
    <EmptyState
      title="Stockage de sauvegarde injoignable"
      description={<span className="mono">{storage.error}</span>}
    />
  );
}

/** Une ligne par base de l'instance : c'est la vue de synthèse. Le détail fichier par
 * fichier vit dans le repli, en dessous. */
function DatabasesTable({
  databases,
  maxCount,
}: {
  databases: DbDatabaseBackups[];
  maxCount: number;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Base</th>
            <th>État</th>
            <th>Dernière sauvegarde</th>
            <th>Copies</th>
          </tr>
        </thead>
        <tbody>
          {databases.map((d) => (
            <tr key={d.name}>
              <td>{targetLabel(d.name)}</td>
              <td>
                <FreshnessBadge overdue={d.overdue} />
              </td>
              <td>
                {d.last_backup_at ? (
                  <>
                    {formatDateTime(d.last_backup_at)}{" "}
                    <span className="text-muted">({formatAgeRough(d.last_backup_at)})</span>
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

function DatabasesCard({ db, storage }: { db: DbBackupsInfo; storage: BackupStorageInfo }) {
  const oldest = oldestComplete(db.backups);
  return (
    <div className="card">
      <div className="card-body">
        <div className="section-header">
          <h3 className="section-title">
            Bases de données <CardBadge available={db.available} overdue={db.overdue} />
          </h3>
        </div>
        {!db.available ? (
          <StorageDown storage={storage} />
        ) : db.databases.length === 0 ? (
          <EmptyState
            title="Aucune sauvegarde de base pour le moment"
            description="La première partira au prochain cycle."
          />
        ) : (
          <>
            <DatabasesTable databases={db.databases} maxCount={db.max_count} />
            <dl className="kv-list card-facts">
              <dt>Cadence</dt>
              <dd>
                <Cadence cron={db.cron} nextRunAt={db.next_run_at} />
              </dd>
              <dt>Conservation</dt>
              <dd>
                {db.max_count} copies par base
                {oldest ? <> · vous pouvez remonter jusqu'au {formatDate(oldest)}</> : null}
              </dd>
            </dl>
            {db.databases_source !== "instance" ? (
              <p className="help-text">
                {db.databases_source === "env"
                  ? "Bases suivies : liste fixée à la main (BACKUP_DATABASES) — une base créée hors de cette liste ne serait pas sauvegardée."
                  : "Instance injoignable : seules les bases déjà présentes dans le stockage sont suivies."}
              </p>
            ) : null}
            {db.backups.length > 0 ? (
              <Disclosure summary={`Détail des ${db.backups.length} fichiers conservés`}>
                <p className="help-text">
                  Chaque cycle produit un <span className="mono">pg_dump</span> par base plus les
                  rôles, vérifie chaque fichier, le chiffre et l'envoie dans le stockage.
                  {db.databases_source === "instance"
                    ? " Toute base créée sur l'instance est reprise automatiquement au cycle suivant."
                    : null}
                </p>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Fichier</th>
                        <th>Base</th>
                        <th>Sauvegardé le</th>
                        <th>Taille</th>
                        <th>État</th>
                      </tr>
                    </thead>
                    <tbody>
                      {db.backups.map((b) => (
                        <tr key={b.name}>
                          <td className="mono">{b.name}</td>
                          <td className="mono">{b.database}</td>
                          <td>{formatDateTime(b.taken_at)}</td>
                          <td className="num">{formatBytes(b.size_bytes)}</td>
                          <td>
                            <CompletenessBadge complete={b.complete} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Disclosure>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function MediaCard({ media, storage }: { media: MediaBackupsInfo; storage: BackupStorageInfo }) {
  const oldest = oldestComplete(media.archives);
  const last = media.archives.find((a) => a.complete);
  return (
    <div className="card">
      <div className="card-body">
        <div className="section-header">
          <h3 className="section-title">
            Médias — photos &amp; bulletins d'adhésion{" "}
            <CardBadge available={media.available} overdue={media.overdue} />
          </h3>
        </div>
        {!media.available ? (
          <StorageDown storage={storage} />
        ) : (
          <>
            <dl className="kv-list">
              <dt>Dernière archive</dt>
              <dd>
                {media.last_backup_at ? (
                  <>
                    {formatDateTime(media.last_backup_at)}{" "}
                    <span className="text-muted">({formatAgeRough(media.last_backup_at)})</span>
                    {last?.file_count ? (
                      <span className="text-muted">
                        {" "}
                        · {last.file_count.toLocaleString("fr-FR")} fichiers
                      </span>
                    ) : null}
                  </>
                ) : (
                  "aucune pour le moment"
                )}
              </dd>
              <dt>Cadence</dt>
              <dd>
                <Cadence cron={media.cron} nextRunAt={media.next_run_at} />
              </dd>
              <dt>Conservation</dt>
              <dd>
                {media.count} / {media.max_count} archives · {formatBytes(media.total_size_bytes)}
                {oldest ? <> · vous pouvez remonter jusqu'au {formatDate(oldest)}</> : null}
              </dd>
            </dl>
            {media.archives.length > 0 ? (
              <Disclosure summary={`Détail des ${media.archives.length} archives conservées`}>
                <p className="help-text">
                  Chaque archive est une image complète des médias à un instant : elle suffit à
                  elle seule pour restaurer.
                </p>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Archive</th>
                        <th>Sauvegardée le</th>
                        <th>Fichiers</th>
                        <th>Taille</th>
                        <th>État</th>
                      </tr>
                    </thead>
                    <tbody>
                      {media.archives.map((a) => (
                        <tr key={a.name}>
                          <td className="mono">{a.name}</td>
                          <td>{formatDateTime(a.taken_at)}</td>
                          <td className="num">{a.file_count?.toLocaleString("fr-FR") ?? "—"}</td>
                          <td className="num">{formatBytes(a.size_bytes)}</td>
                          <td>
                            <CompletenessBadge complete={a.complete} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Disclosure>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/** Où vivent les copies, et comment on s'en sert le jour où il faut. La carte tient en une
 * phrase ; le bucket, l'intégrité et la marche à suivre attendent dans le repli. */
function StorageCard({ storage }: { storage: BackupStorageInfo }) {
  const broken = !storage.configured || Boolean(storage.problem) || !storage.reachable;
  return (
    <div className="card">
      <div className="card-body">
        <div className="section-header">
          <h3 className="section-title">
            Stockage &amp; restauration <StorageBadge storage={storage} />
          </h3>
        </div>
        {broken ? (
          <StorageDown storage={storage} />
        ) : (
          <>
            <p className="card-lede">
              Les copies sont chiffrées puis déposées chez un hébergeur externe : elles
              survivent à la perte du serveur, et personne d'autre que nous ne peut les lire.
            </p>
            <dl className="kv-list card-facts">
              <dt>Contenu</dt>
              <dd>
                {storage.artifact_count} sauvegarde{storage.artifact_count > 1 ? "s" : ""}{" "}
                · {formatBytes(storage.total_size_bytes)} · dernier envoi{" "}
                {formatAgeRough(storage.last_upload_at)}
              </dd>
            </dl>
            <Disclosure summary="Détails techniques et marche à suivre pour restaurer">
              <dl className="kv-list">
                <dt>Emplacement</dt>
                <dd>
                  <span className="mono">{storage.bucket}</span>
                  {storage.prefix ? (
                    <>
                      {" "}
                      · préfixe <span className="mono">{storage.prefix}</span>
                    </>
                  ) : null}{" "}
                  · <span className="mono">{storage.endpoint_url}</span> · un dossier par base et
                  un pour les médias
                </dd>
                <dt>Chiffrement</dt>
                <dd>
                  AES-256-GCM avant l'envoi, avec une clé qui ne quitte jamais nos secrets (
                  <span className="mono">BACKUP_S3_ENCRYPTION_KEY</span>) : l'hébergeur ne voit
                  jamais un octet en clair. <strong>Sans cette clé, rien n'est restaurable</strong>{" "}
                  — y compris par nous.
                </dd>
                <dt>Intégrité</dt>
                <dd>
                  chaque fichier est relu (<span className="mono">pg_restore --list</span>) avant
                  d'être chiffré et envoyé, et son manifeste n'est déposé qu'après relecture de
                  l'objet envoyé. Un fichier sans manifeste est un envoi interrompu : jamais
                  compté comme une sauvegarde, retiré au cycle suivant.
                </dd>
                <dt>Restaurer</dt>
                <dd>
                  depuis le conteneur <span className="mono">backup</span> :{" "}
                  <span className="mono">python -m app.maintenance.restore --list</span> pour voir
                  les points disponibles, puis <span className="mono">--dry-run</span> avant de
                  restaurer — voir le README, « Restauration après sinistre ».
                </dd>
              </dl>
              {storage.foreign.length > 0 ? (
                <>
                  <p className="help-text">
                    Objets présents dans le stockage sans faire partie des sauvegardes (déposés à
                    la main) — jamais comptés, jamais supprimés :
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
            </Disclosure>
          </>
        )}
      </div>
    </div>
  );
}

export function BackupsTab() {
  const backupsQuery = useBackups();
  const { hasPermission } = useAuth();

  if (backupsQuery.isLoading) return <SkeletonCard lines={4} />;
  if (backupsQuery.isError) return <ErrorBanner error={backupsQuery.error} />;
  const data = backupsQuery.data;
  if (!data) return null;

  return (
    <div className="stack-gap">
      <StatusPanel data={data} />
      <DatabasesCard db={data.database} storage={data.storage} />
      <MediaCard media={data.media} storage={data.storage} />
      <StorageCard storage={data.storage} />
      {hasPermission("eticmembers.settings.manage") ? (
        <p className="page-footnote">
          Cadence et nombre de copies conservées se règlent dans{" "}
          <Link to="/settings">Réglages</Link>.
        </p>
      ) : null}
    </div>
  );
}
