import {
  DetailItem,
  DetailList,
  Progress,
  ProgressLabel,
  QueryBoundary,
  SectionCard,
  SkeletonCard,
  StatGrid,
  StatTile,
  cn,
  compte,
  formaterAnciennete,
  formaterDuree,
  formaterHorodatage,
  formaterOctets,
} from "@etic-insa/ui";
import type { StatusTon } from "@etic-insa/ui";
import { useSystemMetrics } from "../../hooks/useSystem";
import { usageTone } from "../../utils/usageTone";
import type { Tone } from "../../utils/usageTone";
import type { SystemMetrics } from "../../types/api";
import { formatLoadPct } from "./format";

/** Ancienneté compacte d'une tuile : « 3 j », « 18 h », sans « il y a ». */
const ANCIENNETE_COURTE = { arrondie: true, ilYA: false } as const;

/** Charge CPU rapportée à la capacité ; colorée seulement quand elle mérite l'attention. */
function LoadPct({
  load,
  cpuCount,
}: {
  load: number | null | undefined;
  cpuCount: number | null | undefined;
}) {
  const tone = load === null || load === undefined || !cpuCount ? "neutral" : usageTone(load / cpuCount);
  return (
    <span
      className={cn(
        "font-semibold",
        tone === "warn" && "text-warning",
        tone === "danger" && "text-destructive",
      )}
    >
      {formatLoadPct(load, cpuCount)}
    </span>
  );
}

/** Couleur de la jauge (piste et remplissage) selon son taux d'occupation. */
const METER_TON: Record<Tone, StatusTon> = {
  ok: "neutral",
  neutral: "neutral",
  warn: "warning",
  danger: "destructive",
};

function Meter({ label, used, total }: { label: string; used: number; total: number }) {
  const ratio = total > 0 ? used / total : 0;
  return (
    <Progress
      value={Math.min(100, ratio * 100)}
      ton={METER_TON[usageTone(ratio)]}
      size="lg"
      className="gap-1.5"
    >
      <ProgressLabel>{label}</ProgressLabel>
      <span className="ml-auto text-sm text-muted-foreground tabular-nums">
        {formaterOctets(used)} / {formaterOctets(total)} ({Math.round(ratio * 100)} %)
      </span>
    </Progress>
  );
}

function backupsTile(backups: SystemMetrics["backups"]): { valeur: string; ton: StatusTon } {
  if (!backups.storage_configured) return { valeur: "Aucune", ton: "destructive" };
  if (backups.storage_reachable === false) return { valeur: "Bucket injoignable", ton: "destructive" };
  if (backups.db_backup_overdue || backups.media_backup_overdue) {
    return { valeur: "En retard", ton: "destructive" };
  }
  if (backups.last_db_backup_at === null && backups.last_media_backup_at === null) {
    return { valeur: "Inconnues", ton: "neutral" };
  }
  return { valeur: "À jour", ton: "success" };
}

export function MetricsTab() {
  const metricsQuery = useSystemMetrics();
  return (
    <div className="flex flex-col gap-4">
      <QueryBoundary requete={metricsQuery} squelette={<SkeletonCard lignes={4} />}>
        {(m) => <Metrics m={m} />}
      </QueryBoundary>
    </div>
  );
}

function Metrics({ m }: { m: SystemMetrics }) {
  const openTotal =
    m.incidents.open_critical + m.incidents.open_error + m.incidents.open_warning;
  const memUsed =
    m.system.memory.total_bytes !== null && m.system.memory.available_bytes !== null
      ? m.system.memory.total_bytes - m.system.memory.available_bytes
      : null;

  return (
    <div className="flex flex-col gap-4">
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
          valeur={openTotal === 0 ? "Aucune" : openTotal}
          ton={openTotal === 0 ? "success" : m.incidents.open_critical > 0 ? "destructive" : "warning"}
          href="/server?tab=errors"
          indication={
            m.incidents.open_critical > 0
              ? `dont ${compte(m.incidents.open_critical, "critique")}`
              : `${compte(m.incidents.last_24h, "événement")} sur 24 h`
          }
        />

        {/* Le bucket S3 est le SEUL lieu des sauvegardes : non configuré ou injoignable,
            il n'y a rien à dater — c'est l'alerte prioritaire de cette tuile. */}
        <StatTile
          libelle="Sauvegardes"
          {...backupsTile(m.backups)}
          href="/server?tab=backups"
          indication={
            !m.backups.storage_configured
              ? "Bucket S3 non configuré"
              : `Base ${formaterAnciennete(m.backups.last_db_backup_at, ANCIENNETE_COURTE)} · médias ${formaterAnciennete(m.backups.last_media_backup_at, ANCIENNETE_COURTE)}`
          }
        />

        <StatTile
          libelle="API en ligne depuis"
          valeur={formaterDuree(m.app.uptime_seconds)}
          indication={`Environnement ${m.app.environment} · Python ${m.app.python_version}`}
        />
      </StatGrid>

      <SectionCard titre="Système">
        <div className="flex flex-col gap-4">
          {memUsed !== null && m.system.memory.total_bytes !== null ? (
            <Meter label="Mémoire (RAM)" used={memUsed} total={m.system.memory.total_bytes} />
          ) : null}
          <Meter label="Disque" used={m.system.disk.used_bytes} total={m.system.disk.total_bytes} />
          <DetailList>
            <DetailItem libelle="Charge CPU (1 / 5 / 15 min)">
              <span className="tabular-nums">
                {m.system.load_1m !== null ? (
                  m.system.cpu_count ? (
                    // Charge moyenne rapportée à la capacité totale (charge ÷ cœurs).
                    <>
                      <LoadPct load={m.system.load_1m} cpuCount={m.system.cpu_count} />
                      {" / "}
                      <LoadPct load={m.system.load_5m} cpuCount={m.system.cpu_count} />
                      {" / "}
                      <LoadPct load={m.system.load_15m} cpuCount={m.system.cpu_count} />
                    </>
                  ) : (
                    `${m.system.load_1m.toFixed(2)} / ${m.system.load_5m?.toFixed(2)} / ${m.system.load_15m?.toFixed(2)}`
                  )
                ) : (
                  "—"
                )}
                {m.system.cpu_count ? ` — ${m.system.cpu_count} cœurs` : ""}
              </span>
            </DetailItem>
            <DetailItem libelle="Espace disque libre">
              <span className="tabular-nums">{formaterOctets(m.system.disk.free_bytes)}</span>
            </DetailItem>
          </DetailList>
        </div>
      </SectionCard>

      <SectionCard titre="Base de données">
        <DetailList>
          <DetailItem libelle="Moteur">{m.database.engine}</DetailItem>
          <DetailItem libelle="Taille">
            <span className="tabular-nums">{formaterOctets(m.database.size_bytes)}</span>
          </DetailItem>
          <DetailItem libelle="Connexions actives">{m.database.active_connections}</DetailItem>
        </DetailList>
      </SectionCard>

      <p className="text-sm text-muted-foreground">
        Instantané du {formaterHorodatage(m.generated_at)} — actualisation
        automatique toutes les 30 secondes.
      </p>
    </div>
  );
}
