import { Suspense, lazy } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  DetailItem,
  DetailList,
  ErrorBoundary,
  QueryBoundary,
  SectionCard,
  Skeleton,
  StatGrid,
  StatTile,
  compte,
  formaterAnciennete,
  formaterDuree,
  formaterHorodatage,
  formaterOctets,
  participe,
} from "@etic-insa/ui";
import type { StatusTon } from "@etic-insa/ui";
import { useSystemMetrics } from "../../hooks/useSystem";
import { usageTone } from "../../utils/usageTone";
import type { SystemMetrics } from "../../types/api";
import { formatPct } from "./format";
import { Explained, TONE } from "./usageDisplay";
import { MetricsSkeleton } from "./ServerSkeletons";
import { VerdictPanel } from "./VerdictPanel";
import type { Level } from "./VerdictPanel";

// Les graphiques (et recharts, ~420 Ko) ne se chargent qu'avec l'onglet, pas avec le reste
// de l'admin.
const SystemCharts = lazy(() => import("./ResourceCharts"));

/*
 * L'onglet répond d'abord à « est-ce que tout va bien ? » (le panneau de verdict, qui
 * nomme chaque point d'attention), puis montre les quatre états clés (tuiles) et les
 * ressources du serveur en graphiques (courbe du processeur, anneaux de la mémoire et du
 * disque ; vert, orange dès 80 %, rouge dès 90 %). Tuiles, graphiques et panneau lisent le
 * même état, calculé une fois (`deriveStatus`) : le panneau ne juge rien que la page
 * n'affiche déjà.
 */

/** Ancienneté compacte d'une tuile : « 3 j », « 18 h », sans « il y a ». */
const ANCIENNETE_COURTE = { arrondie: true, ilYA: false } as const;

const EXPLICATIONS = {
  moteur:
    "Le logiciel de base de données qui conserve les données de l'application : membres, groupes, mandats, droits…",
  taille:
    "Place occupée sur le disque par la base de l'application (tables et index). Les photos, les bulletins d'adhésion et les sauvegardes n'y sont pas comptés.",
  connexions:
    "Connexions ouvertes en ce moment sur cette base, y compris celles que l'API garde prêtes pour répondre plus vite. Quelques-unes à quelques dizaines, c'est normal ; un nombre qui grimpe sans jamais redescendre signale des connexions qui ne se referment pas.",
} as const;

/** Les ressources du serveur, dans l'ordre des points d'attention. */
const RESOURCES = {
  cpu: {
    label: "Processeur",
    feminin: false,
    explication:
      "Charge moyenne de la dernière minute, rapportée au nombre de cœurs : à 100 %, tous les cœurs travaillent sans répit ; au-delà, des tâches attendent leur tour et l'application ralentit.",
  },
  memory: {
    label: "Mémoire (RAM)",
    feminin: true,
    explication:
      "Mémoire vive occupée sur l'ensemble du serveur, pas seulement par l'application. Près de 100 %, le serveur ralentit, puis peut arrêter des programmes pour en libérer.",
  },
  disk: {
    label: "Disque",
    feminin: false,
    explication:
      "Occupation du disque du serveur. Plein, la base de données ne peut plus rien enregistrer et les envois de fichiers (photos, bulletins) échouent.",
  },
} as const;

type ResourceKey = keyof typeof RESOURCES;
const RESOURCE_KEYS = Object.keys(RESOURCES) as ResourceKey[];

/** Nom lisible du moteur rapporté par le backend (nom du dialecte SQLAlchemy). */
const MOTEURS: Record<string, string> = { postgresql: "PostgreSQL", sqlite: "SQLite" };

/** État des sauvegardes : la tuile, et le point d'attention quand il y en a un. Le bucket
 * S3 est le SEUL lieu des sauvegardes : non configuré ou injoignable, il n'y a rien à
 * dater — c'est l'alerte prioritaire. */
function backupsStatus(b: SystemMetrics["backups"]): {
  valeur: string;
  ton: StatusTon;
  indication: string;
  issue: string | null;
} {
  if (!b.storage_configured) {
    return {
      valeur: "Aucune",
      ton: "destructive",
      indication: "Bucket S3 non configuré",
      issue: "Aucune sauvegarde : bucket S3 non configuré",
    };
  }
  const indication = `Base ${formaterAnciennete(b.last_db_backup_at, ANCIENNETE_COURTE)} · médias ${formaterAnciennete(b.last_media_backup_at, ANCIENNETE_COURTE)}`;
  if (b.storage_reachable === false) {
    return {
      valeur: "Bucket injoignable",
      ton: "destructive",
      indication,
      issue: "Sauvegardes : bucket injoignable",
    };
  }
  if (b.db_backup_overdue || b.media_backup_overdue) {
    return { valeur: "En retard", ton: "destructive", indication, issue: "Sauvegardes en retard" };
  }
  if (b.last_db_backup_at === null && b.last_media_backup_at === null) {
    return { valeur: "Inconnues", ton: "neutral", indication, issue: null };
  }
  return { valeur: "À jour", ton: "success", indication, issue: null };
}

/** Taux d'occupation des ressources, `null` quand le système ne le donne pas. */
function resourceRatios(m: SystemMetrics): Record<ResourceKey, number | null> {
  const { memory, disk, load_1m, cpu_count } = m.system;
  return {
    cpu: load_1m !== null && cpu_count ? load_1m / cpu_count : null,
    memory:
      memory.total_bytes && memory.available_bytes !== null
        ? (memory.total_bytes - memory.available_bytes) / memory.total_bytes
        : null,
    disk: disk.total_bytes > 0 ? disk.used_bytes / disk.total_bytes : null,
  };
}

/** L'état de la page, calculé une fois pour les tuiles, les jauges et le panneau. */
function deriveStatus(m: SystemMetrics) {
  const { open_critical, open_error, open_warning } = m.incidents;
  return {
    openTotal: open_critical + open_error + open_warning,
    backups: backupsStatus(m.backups),
    ratios: resourceRatios(m),
  };
}

type Status = ReturnType<typeof deriveStatus>;

interface Issue {
  level: Exclude<Level, "ok">;
  text: string;
  href?: string;
}

/** Les points d'attention, du plus grave au moins grave. */
function buildIssues(m: SystemMetrics, s: Status): Issue[] {
  const issues: Issue[] = [];
  if (!m.database.reachable) issues.push({ level: "down", text: "Base de données injoignable" });
  const critical = m.incidents.open_critical;
  if (s.openTotal > 0) {
    issues.push({
      level: critical > 0 ? "down" : "warn",
      text:
        `${compte(s.openTotal, "erreur")} ${participe("ouvert", s.openTotal, true)}` +
        (critical > 0 ? `, dont ${compte(critical, "critique")}` : ""),
      href: "/server?tab=errors",
    });
  }
  if (s.backups.issue) {
    issues.push({ level: "down", text: s.backups.issue, href: "/server?tab=backups" });
  }
  for (const key of RESOURCE_KEYS) {
    const ratio = s.ratios[key];
    const { level } = TONE[usageTone(ratio)];
    if (level !== "ok") issues.push({ level, text: `${RESOURCES[key].label} à ${formatPct(ratio)}` });
  }
  return [...issues.filter((i) => i.level === "down"), ...issues.filter((i) => i.level === "warn")];
}

function HealthPanel({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) {
    return (
      <VerdictPanel
        level="ok"
        title="Tout fonctionne normalement"
        detail="Aucun point d'attention : base de données, erreurs, sauvegardes et ressources du serveur ne signalent rien d'anormal."
      />
    );
  }
  return (
    <VerdictPanel
      level={issues[0].level}
      title={`${compte(issues.length, "point")} d'attention`}
      detail={
        <ul
          aria-label="Points d'attention"
          className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm text-foreground"
        >
          {/* Sans icône par point : le signe du panneau dit déjà la gravité (le pire point,
              listé en premier). */}
          {issues.map(({ text, href }) => (
            <li key={text}>
              {href ? (
                <Link to={href} className="underline-offset-4 hover:underline">
                  {text}
                </Link>
              ) : (
                text
              )}
            </li>
          ))}
        </ul>
      }
    />
  );
}

export function MetricsTab() {
  const metricsQuery = useSystemMetrics();
  return (
    <div className="flex flex-col gap-4">
      <QueryBoundary requete={metricsQuery} squelette={<MetricsSkeleton />}>
        {(m) => <Metrics m={m} />}
      </QueryBoundary>
    </div>
  );
}

function Metrics({ m }: { m: SystemMetrics }) {
  const s = deriveStatus(m);
  const { memory, disk, cpu_count, load_1m } = m.system;
  const details: Record<ResourceKey, ReactNode> = {
    cpu:
      load_1m === null
        ? "Charge indisponible sur ce système"
        : cpu_count
          ? compte(cpu_count, "cœur")
          : // Sans nombre de cœurs, pas de pourcentage : la charge brute reste une mesure.
            `Charge brute sur 1 min : ${load_1m.toFixed(2)} (nombre de cœurs inconnu)`,
    memory:
      s.ratios.memory !== null && memory.total_bytes !== null && memory.available_bytes !== null
        ? `${formaterOctets(memory.total_bytes - memory.available_bytes)} sur ${formaterOctets(memory.total_bytes)}`
        : "Mémoire indisponible sur ce système",
    disk: `${formaterOctets(disk.used_bytes)} sur ${formaterOctets(disk.total_bytes)}`,
  };
  const resource = (key: ResourceKey) => ({
    ...RESOURCES[key],
    ratio: s.ratios[key],
    detail: details[key],
  });

  return (
    <div className="flex flex-col gap-4">
      <HealthPanel issues={buildIssues(m, s)} />

      <StatGrid>
        <StatTile
          libelle="Base de données"
          valeur={m.database.reachable ? "Opérationnelle" : "Injoignable"}
          ton={m.database.reachable ? "success" : "destructive"}
          href="/server?tab=storage"
          indication={m.database.latency_ms !== null ? `Latence ${m.database.latency_ms.toLocaleString("fr-FR")} ms` : "—"}
        />

        <StatTile
          libelle="Erreurs ouvertes"
          valeur={s.openTotal === 0 ? "Aucune" : s.openTotal}
          ton={s.openTotal === 0 ? "success" : m.incidents.open_critical > 0 ? "destructive" : "warning"}
          href="/server?tab=errors"
          indication={
            m.incidents.open_critical > 0
              ? `dont ${compte(m.incidents.open_critical, "critique")}`
              : `${compte(m.incidents.last_24h, "événement")} sur 24 h`
          }
        />

        <StatTile
          libelle="Sauvegardes"
          valeur={s.backups.valeur}
          ton={s.backups.ton}
          indication={s.backups.indication}
          href="/server?tab=backups"
        />

        <StatTile
          libelle="API en ligne depuis"
          valeur={formaterDuree(m.app.uptime_seconds)}
          indication={`Environnement ${m.app.environment} · Python ${m.app.python_version}`}
        />
      </StatGrid>

      <SectionCard titre="Système">
        {/* Le fichier des graphiques peut manquer (admin redéployée pendant que la page était
            ouverte) : l'échec reste dans cette section au lieu d'emporter tout l'onglet. */}
        <ErrorBoundary
          secours={() => (
            <p className="text-sm text-muted-foreground">
              Les graphiques n'ont pas pu se charger (l'admin a peut-être été mise à jour) :
              rechargez la page.
            </p>
          )}
        >
          <Suspense fallback={<Skeleton className="h-72 w-full" />}>
            <SystemCharts cpu={resource("cpu")} memory={resource("memory")} disk={resource("disk")} />
          </Suspense>
        </ErrorBoundary>
      </SectionCard>

      <SectionCard titre="Base de données">
        <DetailList>
          <DetailItem libelle={<Explained explication={EXPLICATIONS.moteur}>Moteur</Explained>}>
            {MOTEURS[m.database.engine] ?? m.database.engine}
          </DetailItem>
          <DetailItem libelle={<Explained explication={EXPLICATIONS.taille}>Taille</Explained>}>
            <span className="tabular-nums">{formaterOctets(m.database.size_bytes)}</span>
          </DetailItem>
          <DetailItem
            libelle={<Explained explication={EXPLICATIONS.connexions}>Connexions actives</Explained>}
          >
            {m.database.active_connections}
          </DetailItem>
        </DetailList>
      </SectionCard>

      <p className="text-sm text-muted-foreground">
        Instantané du {formaterHorodatage(m.generated_at)} — actualisation
        automatique toutes les 30 secondes.
      </p>
    </div>
  );
}
