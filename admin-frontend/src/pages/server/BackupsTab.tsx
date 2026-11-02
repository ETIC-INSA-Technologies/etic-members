import { useMemo } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Button,
  Card,
  DataTable,
  DetailItem,
  DetailList,
  Disclosure,
  EmptyState,
  ErrorBanner,
  ExplainedBadge,
  QueryBoundary,
  SectionCard,
  SkeletonCard,
  StatusBadge,
  cn,
  compte,
  createDataTableColumnHelper,
  formaterAnciennete,
  formaterDate,
  formaterDateHeure,
  formaterOctets,
  participe,
  useDataTable,
} from "@etic-insa/ui";
import type { DataTableColumnDef } from "@etic-insa/ui";
import { CheckIcon, HardDriveDownloadIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { isBackupRunActive, useBackups, useRunBackup } from "../../hooks/useSystem";
import { useAuth } from "../../auth/AuthContext";
import { MONO } from "../../utils/classes";
import { describeCron, formatCountdown } from "./format";
import type {
  BackupArtifact,
  BackupRun,
  BackupStorageInfo,
  BackupsOverview,
  DbBackupsInfo,
  DbDatabaseBackups,
  MediaArchive,
  MediaBackupsInfo,
} from "../../types/api";

/*
 * Cette page répond, dans cet ordre, aux trois seules questions qu'un administrateur se pose
 * en l'ouvrant : « est-ce que tout est sauvegardé ? » (le panneau de verdict), « de quand
 * datent les copies et jusqu'où puis-je remonter ? » (les deux cartes), « où sont-elles et
 * comment on restaure ? » (la carte stockage). Tout le reste — l'inventaire fichier par
 * fichier, les réglages du bucket — vit derrière un repli : consultable, hors du chemin.
 * Tous les états sont calculés par le backend ; la page n'infère rien.
 */

type Level = "ok" | "warn" | "down";

const LEVEL_ICON: Record<Level, LucideIcon> = {
  ok: CheckIcon,
  warn: TriangleAlertIcon,
  down: XIcon,
};

/** Bordure du panneau et pastille du signe : la couleur porte l'état, le signe le redit
 * pour qui ne la voit pas. */
const LEVEL_PANEL: Record<Level, string> = {
  ok: "ring-success/35",
  warn: "ring-warning/40",
  down: "ring-destructive/40",
};

const LEVEL_MARK: Record<Level, string> = {
  ok: "bg-success/10 text-success",
  warn: "bg-warning/10 text-warning",
  down: "bg-destructive/10 text-destructive",
};

/** Fraîcheur d'une cible (base ou médias), telle que le backend l'a tranchée. */
function FreshnessBadge({ overdue }: { overdue: boolean | null }) {
  if (overdue === null) return <StatusBadge>Aucune sauvegarde</StatusBadge>;
  if (overdue) return <StatusBadge ton="destructive">En retard</StatusBadge>;
  return <StatusBadge ton="success">À jour</StatusBadge>;
}

/** Fraîcheur d'une carte entière : sans stockage joignable, l'état n'est pas « aucune
 * sauvegarde » mais « on n'en sait rien » — la carte le dit ainsi plutôt que d'affirmer. */
function CardBadge({ available, overdue }: { available: boolean; overdue: boolean | null }) {
  if (!available) return <StatusBadge ton="destructive">Indisponible</StatusBadge>;
  return <FreshnessBadge overdue={overdue} />;
}

const INCOMPLETE_EXPLANATION =
  "Objet présent sans son manifeste : l'envoi a été interrompu. Cet artefact ne restaurera rien ; le prochain cycle réussi le retire.";

/** État d'UN artefact du bucket : complet (manifeste déposé après vérification) ou envoi
 * interrompu — non vide, daté de frais, mais qui ne restaurera rien. L'explication :
 * infobulle au survol et au focus, et texte pour les lecteurs d'écran. */
function CompletenessBadge({ complete }: { complete: boolean }) {
  if (complete) return <StatusBadge ton="success">Complète</StatusBadge>;
  return (
    <ExplainedBadge explication={INCOMPLETE_EXPLANATION}>
      <StatusBadge ton="warning">Envoi interrompu</StatusBadge>
    </ExplainedBadge>
  );
}

/** Badge d'ensemble du stockage. */
function StorageBadge({ storage }: { storage: BackupStorageInfo }) {
  if (!storage.configured) return <StatusBadge ton="destructive">Non configuré</StatusBadge>;
  if (storage.problem) return <StatusBadge ton="destructive">À corriger</StatusBadge>;
  if (!storage.reachable) return <StatusBadge ton="destructive">Injoignable</StatusBadge>;
  return <StatusBadge ton="success">Opérationnel</StatusBadge>;
}

/** Titre de carte suivi de son badge d'état. */
function CardTitleWithBadge({ children, badge }: { children: ReactNode; badge: ReactNode }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {children} {badge}
    </span>
  );
}

/** Libellé humain d'une cible : « globals » est le dump des rôles et des accès de
 * l'instance, pas une base de données. */
function targetLabel(name: string | null): ReactNode {
  if (name === "globals") {
    return (
      <>
        <span className={MONO}>globals</span> <span className="text-muted-foreground">(rôles &amp; accès)</span>
      </>
    );
  }
  return <span className={MONO}>{name ?? "?"}</span>;
}

/** Repli d'une carte, sous un filet : le titre porte le compte, le contenu n'existe qu'à
 * l'ouverture. */
function BackupDetails({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <Disclosure
      variante="discret"
      titre={summary}
      className="mt-3 border-t pt-2"
      classNameDeclencheur="-ml-2"
    >
      {children}
    </Disclosure>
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
          {human} <span className="text-muted-foreground">UTC</span>
        </>
      ) : (
        <span className={MONO}>{cron}</span>
      )}
      {nextRunAt ? (
        <span className="text-muted-foreground"> · prochaine le {formaterDateHeure(nextRunAt)}</span>
      ) : null}
    </>
  );
}

/** Tableau en lecture seule, sans tri : l'ordre est celui que rend le backend. */
function StaticTable<T extends object>({
  libelle,
  donnees,
  colonnes,
  idLigne,
}: {
  libelle: string;
  donnees: T[];
  colonnes: DataTableColumnDef<T>[];
  idLigne: (ligne: T) => string;
}) {
  const table = useDataTable({ donnees, colonnes, idLigne });
  return <DataTable table={table} libelle={libelle} />;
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
          <span className={MONO}>BACKUP_S3_BUCKET</span>) — normal sur un poste de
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
          <span className={MONO}>{storage.error}</span>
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
        Dernière sauvegarde {formaterAnciennete(lastAt, { arrondie: true })}
        {countdown ? ` · prochaine ${countdown}` : null}
        {storage.incomplete_count > 0
          ? ` · ${compte(storage.incomplete_count, "envoi")} ${participe("interrompu", storage.incomplete_count, false)}, ${participe("nettoyé", storage.incomplete_count, false)} au prochain cycle`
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
    <div className="flex flex-col gap-3">
      <Card
        className={cn(
          "flex-row flex-wrap items-center gap-3.5 px-4 py-3.5",
          LEVEL_PANEL[verdict.level],
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-full",
            LEVEL_MARK[verdict.level],
          )}
        >
          <LevelIcon className="size-4.5" />
        </span>
        <div className="min-w-48 flex-1">
          <p className="text-base font-semibold">{verdict.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{verdict.detail}</p>
        </div>
        {/* Une roue tant que la sauvegarde tourne : le bouton est grisé, mais il n'est pas
            figé. */}
        <Button
          enCours={inFlight}
          libelleEnCours="Sauvegarde en cours…"
          disabled={!usable}
          onClick={() => {
            runDb.mutate("database");
            runMedia.mutate("media");
          }}
        >
          <HardDriveDownloadIcon data-icon="inline-start" />
          Sauvegarder maintenant
        </Button>
      </Card>
      <ErrorBanner erreur={error} />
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
      <p className="text-sm text-muted-foreground">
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
          <p key={run.id} className="text-sm text-muted-foreground">
            <StatusBadge ton="destructive">Échec</StatusBadge> Sauvegarde{" "}
            {run.target === "media" ? "des médias" : "des bases"} lancée le{" "}
            {formaterDateHeure(run.requested_at)} : {run.message ?? "échec inconnu."}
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
        titre="Aucun stockage de sauvegarde configuré"
        description={
          <>
            La variable <span className={MONO}>BACKUP_S3_BUCKET</span> est vide{" "}: il n'existe donc
            aucune sauvegarde.
          </>
        }
      />
    );
  }
  if (storage.problem) {
    return <EmptyState titre="Stockage de sauvegarde indisponible" description={storage.problem} />;
  }
  return (
    <EmptyState
      titre="Stockage de sauvegarde injoignable"
      description={<span className={MONO}>{storage.error}</span>}
    />
  );
}

const aideBase = createDataTableColumnHelper<DbDatabaseBackups>();
const aideDump = createDataTableColumnHelper<BackupArtifact>();
const aideArchive = createDataTableColumnHelper<MediaArchive>();
type ForeignObject = BackupStorageInfo["foreign"][number];
const aideObjet = createDataTableColumnHelper<ForeignObject>();

const NUM = { className: "tabular-nums" };

/** Une ligne par base de l'instance : c'est la vue de synthèse. Le détail fichier par
 * fichier vit dans le repli, en dessous. */
function databaseColumns(maxCount: number) {
  return aideBase.columns([
    aideBase.accessor("name", {
      header: "Base",
      enableSorting: false,
      cell: ({ row }) => targetLabel(row.original.name),
    }),
    aideBase.accessor("overdue", {
      header: "État",
      enableSorting: false,
      cell: ({ row }) => <FreshnessBadge overdue={row.original.overdue} />,
    }),
    aideBase.accessor("last_backup_at", {
      header: "Dernière sauvegarde",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.last_backup_at ? (
          <>
            {formaterDateHeure(row.original.last_backup_at)}{" "}
            <span className="text-muted-foreground">({formaterAnciennete(row.original.last_backup_at, { arrondie: true })})</span>
          </>
        ) : (
          "—"
        ),
    }),
    aideBase.accessor("count", {
      header: "Copies",
      enableSorting: false,
      meta: NUM,
      cell: ({ row }) => `${row.original.count} / ${maxCount}`,
    }),
  ]);
}

const DUMP_COLUMNS = aideDump.columns([
  aideDump.accessor("name", {
    header: "Fichier",
    enableSorting: false,
    cell: ({ row }) => <span className={MONO}>{row.original.name}</span>,
  }),
  aideDump.accessor("database", {
    header: "Base",
    enableSorting: false,
    cell: ({ row }) => <span className={MONO}>{row.original.database}</span>,
  }),
  aideDump.accessor("taken_at", {
    header: "Sauvegardé le",
    enableSorting: false,
    cell: ({ row }) => formaterDateHeure(row.original.taken_at),
  }),
  aideDump.accessor("size_bytes", {
    header: "Taille",
    enableSorting: false,
    meta: NUM,
    cell: ({ row }) => formaterOctets(row.original.size_bytes),
  }),
  aideDump.accessor("complete", {
    header: "État",
    enableSorting: false,
    cell: ({ row }) => <CompletenessBadge complete={row.original.complete} />,
  }),
]);

const ARCHIVE_COLUMNS = aideArchive.columns([
  aideArchive.accessor("name", {
    header: "Archive",
    enableSorting: false,
    cell: ({ row }) => <span className={MONO}>{row.original.name}</span>,
  }),
  aideArchive.accessor("taken_at", {
    header: "Sauvegardée le",
    enableSorting: false,
    cell: ({ row }) => formaterDateHeure(row.original.taken_at),
  }),
  aideArchive.accessor("file_count", {
    header: "Fichiers",
    enableSorting: false,
    meta: NUM,
    cell: ({ row }) => row.original.file_count?.toLocaleString("fr-FR") ?? "—",
  }),
  aideArchive.accessor("size_bytes", {
    header: "Taille",
    enableSorting: false,
    meta: NUM,
    cell: ({ row }) => formaterOctets(row.original.size_bytes),
  }),
  aideArchive.accessor("complete", {
    header: "État",
    enableSorting: false,
    cell: ({ row }) => <CompletenessBadge complete={row.original.complete} />,
  }),
]);

const FOREIGN_COLUMNS = aideObjet.columns([
  aideObjet.accessor("key", {
    header: "Objet",
    enableSorting: false,
    cell: ({ row }) => <span className={MONO}>{row.original.key}</span>,
  }),
  aideObjet.accessor("last_modified", {
    header: "Modifié",
    enableSorting: false,
    cell: ({ row }) => formaterDateHeure(row.original.last_modified),
  }),
  aideObjet.accessor("size_bytes", {
    header: "Taille",
    enableSorting: false,
    meta: NUM,
    cell: ({ row }) => formaterOctets(row.original.size_bytes),
  }),
]);

function DatabasesCard({ db, storage }: { db: DbBackupsInfo; storage: BackupStorageInfo }) {
  const oldest = oldestComplete(db.backups);
  const colonnes = useMemo(() => databaseColumns(db.max_count), [db.max_count]);
  return (
    <SectionCard
      titre={
        <CardTitleWithBadge badge={<CardBadge available={db.available} overdue={db.overdue} />}>
          Bases de données
        </CardTitleWithBadge>
      }
    >
      {!db.available ? (
        <StorageDown storage={storage} />
      ) : db.databases.length === 0 ? (
        <EmptyState
          titre="Aucune sauvegarde de base pour le moment"
          description="La première partira au prochain cycle."
        />
      ) : (
        <div className="flex flex-col gap-3">
          <StaticTable
            libelle="Sauvegardes par base"
            donnees={db.databases}
            colonnes={colonnes}
            idLigne={(d) => d.name}
          />
          <DetailList>
            <DetailItem libelle="Cadence">
              <Cadence cron={db.cron} nextRunAt={db.next_run_at} />
            </DetailItem>
            <DetailItem libelle="Conservation">
              {db.max_count} copies par base
              {oldest ? <> · vous pouvez remonter jusqu'au {formaterDate(oldest)}</> : null}
            </DetailItem>
          </DetailList>
          {db.databases_source !== "instance" ? (
            <p className="text-sm text-muted-foreground">
              {db.databases_source === "env"
                ? "Bases suivies : liste fixée à la main (BACKUP_DATABASES) — une base créée hors de cette liste ne serait pas sauvegardée."
                : "Instance injoignable : seules les bases déjà présentes dans le stockage sont suivies."}
            </p>
          ) : null}
          {db.backups.length > 0 ? (
            <BackupDetails summary={`Détail des ${db.backups.length} fichiers conservés`}>
              <p className="text-sm text-muted-foreground">
                Chaque cycle produit un <span className={MONO}>pg_dump</span> par base plus les
                rôles, vérifie chaque fichier, le chiffre et l'envoie dans le stockage.
                {db.databases_source === "instance"
                  ? " Toute base créée sur l'instance est reprise automatiquement au cycle suivant."
                  : null}
              </p>
              <StaticTable
                libelle="Fichiers de sauvegarde des bases"
                donnees={db.backups}
                colonnes={DUMP_COLUMNS}
                idLigne={(b) => b.name}
              />
            </BackupDetails>
          ) : null}
        </div>
      )}
    </SectionCard>
  );
}

function MediaCard({ media, storage }: { media: MediaBackupsInfo; storage: BackupStorageInfo }) {
  const oldest = oldestComplete(media.archives);
  const last = media.archives.find((a) => a.complete);
  return (
    <SectionCard
      titre={
        <CardTitleWithBadge
          badge={<CardBadge available={media.available} overdue={media.overdue} />}
        >
          Médias — photos &amp; bulletins d'adhésion
        </CardTitleWithBadge>
      }
    >
      {!media.available ? (
        <StorageDown storage={storage} />
      ) : (
        <div className="flex flex-col gap-3">
          <DetailList>
            <DetailItem libelle="Dernière archive">
              {media.last_backup_at ? (
                <>
                  {formaterDateHeure(media.last_backup_at)}{" "}
                  <span className="text-muted-foreground">({formaterAnciennete(media.last_backup_at, { arrondie: true })})</span>
                  {last?.file_count ? (
                    <span className="text-muted-foreground">
                      {" "}
                      · {last.file_count.toLocaleString("fr-FR")} fichiers
                    </span>
                  ) : null}
                </>
              ) : (
                "aucune pour le moment"
              )}
            </DetailItem>
            <DetailItem libelle="Cadence">
              <Cadence cron={media.cron} nextRunAt={media.next_run_at} />
            </DetailItem>
            <DetailItem libelle="Conservation">
              {media.count} / {media.max_count} archives · {formaterOctets(media.total_size_bytes)}
              {oldest ? <> · vous pouvez remonter jusqu'au {formaterDate(oldest)}</> : null}
            </DetailItem>
          </DetailList>
          {media.archives.length > 0 ? (
            <BackupDetails summary={`Détail des ${media.archives.length} archives conservées`}>
              <p className="text-sm text-muted-foreground">
                Chaque archive est une image complète des médias à un instant : elle suffit à
                elle seule pour restaurer.
              </p>
              <StaticTable
                libelle="Archives des médias"
                donnees={media.archives}
                colonnes={ARCHIVE_COLUMNS}
                idLigne={(a) => a.name}
              />
            </BackupDetails>
          ) : null}
        </div>
      )}
    </SectionCard>
  );
}

/** Où vivent les copies, et comment on s'en sert le jour où il faut. La carte tient en une
 * phrase ; le bucket, l'intégrité et la marche à suivre attendent dans le repli. */
function StorageCard({ storage }: { storage: BackupStorageInfo }) {
  const broken = !storage.configured || Boolean(storage.problem) || !storage.reachable;
  return (
    <SectionCard
      titre={
        <CardTitleWithBadge badge={<StorageBadge storage={storage} />}>
          Stockage &amp; restauration
        </CardTitleWithBadge>
      }
    >
      {broken ? (
        <StorageDown storage={storage} />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            Les copies sont chiffrées puis déposées chez un hébergeur externe : elles
            survivent à la perte du serveur, et personne d'autre que nous ne peut les lire.
          </p>
          <DetailList>
            <DetailItem libelle="Contenu">
              {compte(storage.artifact_count, "sauvegarde")}{" "}
              · {formaterOctets(storage.total_size_bytes)} · dernier envoi{" "}
              {formaterAnciennete(storage.last_upload_at, { arrondie: true })}
            </DetailItem>
          </DetailList>
          <BackupDetails summary="Détails techniques et marche à suivre pour restaurer">
            {/* Des paragraphes longs : une colonne, quelle que soit la largeur. */}
            <DetailList disposition="pile">
              <DetailItem libelle="Emplacement">
                <span className={MONO}>{storage.bucket}</span>
                {storage.prefix ? (
                  <>
                    {" "}
                    · préfixe <span className={MONO}>{storage.prefix}</span>
                  </>
                ) : null}{" "}
                · <span className={MONO}>{storage.endpoint_url}</span> · un dossier par base et
                un pour les médias
              </DetailItem>
              <DetailItem libelle="Chiffrement">
                AES-256-GCM avant l'envoi, avec une clé qui ne quitte jamais nos secrets (
                <span className={MONO}>BACKUP_S3_ENCRYPTION_KEY</span>) : l'hébergeur ne voit
                jamais un octet en clair. <strong>Sans cette clé, rien n'est restaurable</strong>{" "}
                — y compris par nous.
              </DetailItem>
              <DetailItem libelle="Intégrité">
                chaque fichier est relu (<span className={MONO}>pg_restore --list</span>) avant
                d'être chiffré et envoyé, et son manifeste n'est déposé qu'après relecture de
                l'objet envoyé. Un fichier sans manifeste est un envoi interrompu : jamais
                compté comme une sauvegarde, retiré au cycle suivant.
              </DetailItem>
              <DetailItem libelle="Restaurer">
                depuis le conteneur <span className={MONO}>backup</span> :{" "}
                <span className={MONO}>python -m app.maintenance.restore --list</span> pour voir
                les points disponibles, puis <span className={MONO}>--dry-run</span> avant de
                restaurer — voir le README, « Restauration après sinistre ».
              </DetailItem>
            </DetailList>
            {storage.foreign.length > 0 ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Objets présents dans le stockage sans faire partie des sauvegardes (déposés à
                  la main) — jamais comptés, jamais supprimés :
                </p>
                <StaticTable
                  libelle="Objets étrangers aux sauvegardes"
                  donnees={storage.foreign}
                  colonnes={FOREIGN_COLUMNS}
                  idLigne={(o) => o.key}
                />
              </>
            ) : null}
          </BackupDetails>
        </div>
      )}
    </SectionCard>
  );
}

export function BackupsTab() {
  const backupsQuery = useBackups();
  const { hasPermission } = useAuth();

  return (
    <div className="flex flex-col gap-4">
      <QueryBoundary requete={backupsQuery} squelette={<SkeletonCard lignes={4} />}>
        {(data) => (
          <>
            <StatusPanel data={data} />
            <DatabasesCard db={data.database} storage={data.storage} />
            <MediaCard media={data.media} storage={data.storage} />
            <StorageCard storage={data.storage} />
            {hasPermission("eticmembers.settings.manage") ? (
              <p className="text-sm text-muted-foreground">
                Cadence et nombre de copies conservées se règlent dans{" "}
                <Link
                  to="/settings"
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  Réglages
                </Link>
                .
              </p>
            ) : null}
          </>
        )}
      </QueryBoundary>
    </div>
  );
}
