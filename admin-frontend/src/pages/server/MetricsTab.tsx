import { Suspense, lazy } from "react";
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
  VerdictPanel,
  compte,
  formaterAnciennete,
  formaterDuree,
  formaterHorodatage,
  formaterOctets,
  formaterPourcentage,
  getEmptyValue,
  nombreFr,
  participe,
} from "@etic-insa/ui";
import type { StatusTon } from "@etic-insa/ui";
import { useSystemMetrics } from "../../hooks/useSystem";
import { usageTone } from "../../utils/usageTone";
import type { SystemMetrics } from "../../types/api";
import { Explained, TONE } from "./usageDisplay";
import { MetricsSkeleton } from "./ServerSkeletons";
// Type seul (effacé à la compilation) : n'entraîne pas recharts dans le paquet principal.
import type { ResourceProps } from "./ResourceCharts";

// Les graphiques (et recharts, ~420 Ko) ne se chargent qu'avec l'onglet, pas avec le reste
// de l'admin.
const SystemCharts = lazy(() => import("./ResourceCharts"));

/*
 * L'onglet montre les quatre états clés (tuiles) et les ressources du serveur en graphiques
 * (courbe du processeur, anneaux de la mémoire et de chaque disque ; vert, orange dès 80 %, rouge
 * dès 90 %). Le panneau de verdict, en tête, n'apparaît que s'il y a des points d'attention
 * et les nomme : quand tout va bien, tuiles et jauges le disent déjà chacune, un bandeau
 * « tout va bien » ferait doublon. Tuiles, graphiques et panneau lisent le même état,
 * calculé une fois (`deriveStatus`) : le panneau ne juge rien que la page n'affiche déjà.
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

type HostDisk = SystemMetrics["system"]["disks"][number];

/** Libellé et explication d'un disque selon ce qu'il porte : en production, le système et
 * les fichiers (volume des médias) sont sur deux disques distincts ; ailleurs, souvent un seul. */
function diskDescription({ roles }: HostDisk): { label: string; explication: string } {
  const system = roles.includes("system");
  const media = roles.includes("media");
  if (system && media) {
    return {
      label: "Disque",
      explication:
        "Occupation du disque du serveur. Plein, l'application ne peut plus rien écrire et les envois de fichiers (photos, bulletins) échouent.",
    };
  }
  if (media) {
    // Les volumes Docker sont tous sur ce disque : les fichiers de l'application, mais aussi
    // la base ETIC Data (constaté sur le VPS ; l'API ne voit que le volume des médias).
    return {
      label: "Disque des données",
      explication:
        "Disque des volumes du serveur : les photos et les bulletins d'adhésion, mais aussi la base de données. Plein, la base ne peut plus rien enregistrer et les envois de fichiers échouent.",
    };
  }
  return {
    label: "Disque système",
    explication:
      "Disque du système du serveur, qui porte l'application elle-même. Plein, elle ne peut plus écrire ses fichiers de travail et peut cesser de répondre.",
  };
}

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

/** Les ressources du serveur, dans l'ordre des points d'attention (processeur, mémoire, puis
 * un anneau par disque distinct), avec leur taux d'occupation, `null` quand le système ne le
 * donne pas. */
function resourceUsages(m: SystemMetrics): { cpu: ResourceProps; fills: ResourceProps[] } {
  const { memory, disks, load_1m, cpu_count } = m.system;
  const memoryUsed =
    memory.total_bytes && memory.available_bytes !== null
      ? memory.total_bytes - memory.available_bytes
      : null;
  return {
    cpu: {
      label: "Processeur",
      feminin: false,
      explication:
        "Charge moyenne de la dernière minute, rapportée au nombre de cœurs : à 100 %, tous les cœurs travaillent sans répit ; au-delà, des tâches attendent leur tour et l'application ralentit.",
      ratio: load_1m !== null && cpu_count ? load_1m / cpu_count : null,
      detail:
        load_1m === null
          ? "Charge indisponible sur ce système"
          : cpu_count
            ? compte(cpu_count, "cœur")
            : // Sans nombre de cœurs, pas de pourcentage : la charge brute reste une mesure.
              `Charge brute sur 1 min : ${load_1m.toFixed(2)} (nombre de cœurs inconnu)`,
    },
    fills: [
      {
        label: "Mémoire (RAM)",
        feminin: true,
        explication:
          "Mémoire vive occupée sur l'ensemble du serveur, pas seulement par l'application. Près de 100 %, le serveur ralentit, puis peut arrêter des programmes pour en libérer.",
        ratio: memoryUsed !== null && memory.total_bytes ? memoryUsed / memory.total_bytes : null,
        detail:
          memoryUsed !== null && memory.total_bytes
            ? `${formaterOctets(memoryUsed)} sur ${formaterOctets(memory.total_bytes)}`
            : "Mémoire indisponible sur ce système",
      },
      ...disks.map((d) => ({
        ...diskDescription(d),
        feminin: false,
        ratio: d.total_bytes > 0 ? d.used_bytes / d.total_bytes : null,
        detail: `${formaterOctets(d.used_bytes)} sur ${formaterOctets(d.total_bytes)}`,
      })),
    ],
  };
}

/** L'état de la page, calculé une fois pour les tuiles, les jauges et le panneau. */
function deriveStatus(m: SystemMetrics) {
  const { open_critical, open_error, open_warning } = m.incidents;
  return {
    openTotal: open_critical + open_error + open_warning,
    backups: backupsStatus(m.backups),
    usages: resourceUsages(m),
  };
}

type Status = ReturnType<typeof deriveStatus>;

interface Issue {
  /** Gravité du point : en panne, ou à surveiller. */
  ton: "destructive" | "warning";
  text: string;
  href?: string;
}

/** Les points d'attention, du plus grave au moins grave. */
function buildIssues(m: SystemMetrics, s: Status): Issue[] {
  const issues: Issue[] = [];
  if (!m.database.reachable) issues.push({ ton: "destructive", text: "Base de données injoignable" });
  const critical = m.incidents.open_critical;
  if (s.openTotal > 0) {
    issues.push({
      ton: critical > 0 ? "destructive" : "warning",
      text:
        `${compte(s.openTotal, "erreur")} ${participe("ouvert", s.openTotal, true)}` +
        (critical > 0 ? `, dont ${compte(critical, "critique")}` : ""),
      href: "/server?tab=errors",
    });
  }
  if (s.backups.issue) {
    issues.push({ ton: "destructive", text: s.backups.issue, href: "/server?tab=backups" });
  }
  for (const { label, ratio } of [s.usages.cpu, ...s.usages.fills]) {
    const { ton } = TONE[usageTone(ratio)];
    if (ton === "destructive" || ton === "warning") {
      issues.push({ ton, text: `${label} à ${formaterPourcentage(ratio)}` });
    }
  }
  return [
    ...issues.filter((i) => i.ton === "destructive"),
    ...issues.filter((i) => i.ton === "warning"),
  ];
}

function HealthPanel({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) return null;
  return (
    <VerdictPanel
      ton={issues[0].ton}
      titre={`${compte(issues.length, "point")} d'attention`}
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

  return (
    <div className="flex flex-col gap-4">
      <HealthPanel issues={buildIssues(m, s)} />

      <StatGrid>
        <StatTile
          libelle="Base de données"
          valeur={m.database.reachable ? "Opérationnelle" : "Injoignable"}
          ton={m.database.reachable ? "success" : "destructive"}
          href="/server?tab=storage"
          indication={m.database.latency_ms !== null ? `Latence ${nombreFr(m.database.latency_ms)} ms` : getEmptyValue()}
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
            <SystemCharts cpu={s.usages.cpu} fills={s.usages.fills} />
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
