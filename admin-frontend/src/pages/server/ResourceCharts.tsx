import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ProgressRing,
  SegmentedControl,
  Skeleton,
  StatusBadge,
  cn,
  formaterPourcentage,
} from "@etic-insa/ui";
import { ChartContainer } from "@etic-insa/ui/charts";
import type { ChartConfig } from "@etic-insa/ui/charts";
import { useCpuHistory } from "../../hooks/useSystem";
import { USAGE_THRESHOLDS, usageTone } from "../../utils/usageTone";
import type { Tone } from "../../utils/usageTone";
import type { CpuHistoryPoint } from "../../types/api";
import { Explained, TONE } from "./usageDisplay";

/*
 * Les ressources du serveur en graphiques : une courbe pour ce qui varie d'une minute à
 * l'autre (processeur), un anneau pour ce qui se remplit (mémoire, disque). Mêmes seuils et
 * mêmes couleurs que le reste de l'onglet : vert, orange dès 80 %, rouge dès 90 %.
 * Pas de carte par ressource : elles partagent la surface de la section, séparées par
 * l'espace seulement.
 *
 * Avec recharts (~420 Ko) : ce module n'est chargé qu'à l'ouverture de l'onglet
 * (`React.lazy` dans `MetricsTab`), pas avec le reste de l'admin.
 */

export interface ResourceProps {
  label: string;
  explication: string;
  feminin: boolean;
  ratio: number | null;
  detail: ReactNode;
}

/** Libellé expliqué, suivi du badge d'état si `tone` est fourni. */
function ResourceTitle({
  label,
  explication,
  feminin,
  tone,
}: Pick<ResourceProps, "label" | "explication" | "feminin"> & { tone?: (typeof TONE)[Tone] }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Explained explication={explication}>
        {/* Un cran au-dessus du détail qu'il coiffe (text-sm, text-base en grand écran). */}
        <span className="text-base font-semibold lg:text-lg">{label}</span>
      </Explained>
      {tone?.etat ? <StatusBadge ton={tone.ton}>{tone.etat[feminin ? 1 : 0]}</StatusBadge> : null}
    </div>
  );
}

/**
 * Une ressource qui se remplit (mémoire, disque), en ligne : l'anneau dans la couleur de son
 * état avec le pourcentage au centre, puis le libellé et le détail chiffré. Pas de badge :
 * l'anneau porte déjà l'état par sa couleur (le texte du centre aussi, dès « Élevé ») ; le
 * lecteur d'écran l'entend dans le nom de l'anneau.
 */
function UsageRing({
  label,
  explication,
  feminin,
  ratio,
  detail,
  compact,
}: ResourceProps & { compact: boolean }) {
  const tone = TONE[usageTone(ratio)];
  const etat = tone.etat ? `, ${tone.etat[feminin ? 1 : 0].toLowerCase()}` : "";
  return (
    <div role="group" aria-label={label} className="flex min-w-0 items-center gap-5">
      <ProgressRing
        valeur={ratio === null ? null : ratio * 100}
        ton={tone.ton}
        libelle={`${label} : ${formaterPourcentage(ratio)}${etat}`}
        className={compact ? "lg:size-26" : "lg:size-36"}
      >
        <span className={cn("lg:text-2xl", tone.texte)}>{formaterPourcentage(ratio)}</span>
      </ProgressRing>
      <div className="flex min-w-0 flex-col gap-1.5">
        <ResourceTitle label={label} explication={explication} feminin={feminin} />
        <p className="text-sm text-muted-foreground tabular-nums lg:text-base">{detail}</p>
      </div>
    </div>
  );
}

const PERIODES = [
  { valeur: "1", libelle: "1 h" },
  { valeur: "6", libelle: "6 h" },
  { valeur: "24", libelle: "24 h" },
] as const;

type Periode = (typeof PERIODES)[number]["valeur"];

const heure = (t: number) =>
  new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

interface Datum {
  t: number;
  avg: number;
  max: number;
}

function toData(points: CpuHistoryPoint[]): Datum[] {
  return points.map((p) => ({ t: Date.parse(p.at), avg: p.avg * 100, max: p.max * 100 }));
}

/** Bulle du survol de la courbe : l'heure, la moyenne et le pic de la tranche. */
function CpuTooltip({ active, payload }: { active?: boolean; payload?: ReadonlyArray<{ payload?: Datum }> }) {
  const d = payload?.[0]?.payload;
  if (!active || !d) return null;
  return (
    <div className="rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md tabular-nums">
      <p className="font-medium">{heure(d.t)}</p>
      <p>Moyenne {Math.round(d.avg)} %</p>
      <p className="text-muted-foreground">Pic {Math.round(d.max)} %</p>
    </div>
  );
}

/** Hauteur de la courbe, réglée avec les anneaux de `SystemCharts` : la carte du processeur
 * et la colonne des anneaux font à peu près la même hauteur sur grand écran, à 2 comme à 3
 * anneaux. */
const CHART_HEIGHT = "h-60";

/** Sans configuration de séries : la bulle et la légende sont propres à la page, et les traits
 *  prennent la couleur d'accent. */
const NO_SERIES: ChartConfig = {};

/** Seuil tracé sur la courbe, une seule ligne fine et rouge : le palier « Critique » des
 * badges, lu dans `USAGE_THRESHOLDS` pour que ligne et badges ne divergent jamais. */
const SEUIL_PCT = Math.round(USAGE_THRESHOLDS.danger * 100);
const SEUIL = {
  valeur: SEUIL_PCT,
  couleur: "var(--color-destructive)",
  explication: `Seuil critique : au-delà de ${SEUIL_PCT} %, le processeur est saturé ; les requêtes attendent leur tour et l'application ralentit nettement. Quand la charge du moment le dépasse, elle passe en « Critique » et la page affiche un point d'attention rouge. Une courbe qui reste au-dessus est à surveiller ; un pic bref n'a rien d'inquiétant.`,
} as const;

/** Échantillon d'un trait de la courbe, pour la légende. */
function Swatch({
  couleur,
  tirets,
  opacite = 1,
  epaisseur = 2,
}: {
  couleur: string;
  tirets?: string;
  opacite?: number;
  epaisseur?: number;
}) {
  return (
    <svg width="20" height="8" aria-hidden="true" className="shrink-0">
      <line
        x1="0"
        y1="4"
        x2="20"
        y2="4"
        stroke={couleur}
        strokeOpacity={opacite}
        strokeWidth={epaisseur}
        strokeDasharray={tirets}
      />
    </svg>
  );
}

/** Légende de la courbe, centrée dessous : chaque trait avec son échantillon ; le seuil,
 * avec son « ? ». */
function CpuLegend({ bucketMinutes }: { bucketMinutes: number | null }) {
  return (
    <ul className="flex flex-wrap justify-center gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
      <li className="inline-flex items-center gap-1.5">
        <Swatch couleur="var(--color-primary)" />
        Charge moyenne{bucketMinutes ? ` par tranche de ${bucketMinutes} min` : ""}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <Swatch couleur="var(--color-primary)" tirets="2 3" opacite={0.5} />
        Pic de la tranche
      </li>
      <li className="inline-flex items-center gap-1.5">
        <Swatch couleur={SEUIL.couleur} epaisseur={1} />
        <Explained explication={SEUIL.explication}>Seuil critique ({SEUIL.valeur} %)</Explained>
      </li>
    </ul>
  );
}

/**
 * Le processeur : la charge du moment en grand, et sa courbe sur la période choisie. Une
 * fine ligne rouge marque le seuil critique : un coup d'œil dit si la courbe l'a franchi, et
 * quand.
 */
function CpuHistoryCard({ label, explication, feminin, ratio, detail }: ResourceProps) {
  const [periode, setPeriode] = useState<Periode>("6");
  const hours = Number(periode);
  const historyQuery = useCpuHistory(hours);
  const tone = TONE[usageTone(ratio)];

  const history = historyQuery.data;
  // Recalculé à l'arrivée de nouvelles données seulement, pas à chaque rendu du parent ;
  // la fin de l'axe est l'instant de la réponse, pas celui du rendu.
  const { data, peak, average, since, start, end } = useMemo(() => {
    const data = history ? toData(history.points) : [];
    const end = historyQuery.dataUpdatedAt;
    const start = end - hours * 3600_000;
    // Historique plus court que la période (API redémarrée depuis) : la moyenne ne couvre
    // que les relevés existants, la page le dit (« depuis 10:02 ») au lieu de « sur 6 h ».
    // Historique complet, le premier point tombe jusqu'à un relevé et une demi-tranche après
    // le début (point daté au milieu de sa tranche) ; la minute de plus absorbe l'écart
    // d'horloge entre le poste et le serveur. En deçà, « sur 6 h » reste juste.
    const first = data[0]?.t;
    const marge = history
      ? (history.bucket_seconds + history.sample_seconds + 60) * 1000
      : 0;
    const since = history && first !== undefined && first - start > marge ? first : null;
    return {
      data,
      peak: data.reduce((m, d) => Math.max(m, d.max), 0),
      average: data.length ? data.reduce((s, d) => s + d.avg, 0) / data.length : null,
      since,
      start,
      end,
    };
  }, [history, historyQuery.dataUpdatedAt, hours]);
  const drawable = data.length >= 2;

  let chart: ReactNode;
  if (!history) {
    // Une erreur n'efface pas une courbe déjà tracée : un rafraîchissement manqué garde
    // la dernière, le suivant la remplacera.
    chart = historyQuery.isError ? (
      <p className={cn(CHART_HEIGHT, "grid place-items-center text-sm text-muted-foreground")}>
        Historique indisponible.
      </p>
    ) : (
      <Skeleton className={cn(CHART_HEIGHT, "w-full")} />
    );
  } else if (!drawable) {
    chart = (
      <p
        className={cn(
          CHART_HEIGHT,
          "grid place-items-center px-4 text-center text-sm text-muted-foreground",
        )}
      >
        Historique en cours de constitution : l'API relève la charge en continu depuis son
        dernier démarrage.
      </p>
    );
  } else {
    chart = (
      <div
        role="img"
        aria-label={`Charge processeur sur ${hours} h : moyenne ${Math.round(average ?? 0)} %, pic ${Math.round(peak)} %`}
      >
        <ChartContainer config={NO_SERIES} className={cn(CHART_HEIGHT, "w-full")}>
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="cpu-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--color-primary)" stopOpacity={0.35} />
                <stop offset="95%" stopColor="var(--color-primary)" stopOpacity={0.03} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--color-border)" strokeDasharray="3 3" />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={[start, end]}
              tickFormatter={heure}
              tickLine={false}
              axisLine={false}
              minTickGap={40}
            />
            <YAxis
              domain={[0, Math.max(100, Math.ceil(peak / 25) * 25)]}
              tickFormatter={(v: number) => `${v} %`}
              tickLine={false}
              axisLine={false}
              width={52}
            />
            <ReferenceLine y={SEUIL.valeur} stroke={SEUIL.couleur} strokeWidth={1} />

            <Tooltip content={CpuTooltip} />
            <Area
              dataKey="avg"
              type="monotone"
              stroke="var(--color-primary)"
              strokeWidth={2}
              fill="url(#cpu-fill)"
              isAnimationActive={false}
            />
            <Line
              dataKey="max"
              type="monotone"
              stroke="var(--color-primary)"
              strokeOpacity={0.5}
              strokeDasharray="2 3"
              dot={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      </div>
    );
  }

  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <ResourceTitle label={label} explication={explication} feminin={feminin} tone={tone} />
          <p className="flex flex-wrap items-baseline gap-x-3">
            <span className={cn("text-3xl font-semibold tracking-tight tabular-nums", tone.texte)}>
              {formaterPourcentage(ratio)}
            </span>
            <span className="text-sm text-muted-foreground tabular-nums">{detail}</span>
            {/* La moyenne de la période choisie, à côté de la charge du moment : elle suit le
                sélecteur, comme la courbe. */}
            {drawable && average !== null ? (
              <span className="text-sm text-muted-foreground tabular-nums">
                Moyenne {since === null ? `sur ${hours} h` : `depuis ${heure(since)}`} :{" "}
                <span className={cn("font-medium", TONE[usageTone(average / 100)].texte)}>
                  {formaterPourcentage(average / 100)}
                </span>
              </span>
            ) : null}
          </p>
        </div>
        <SegmentedControl
          aria-label="Période de la courbe"
          valeur={periode}
          onValeurChange={setPeriode}
          options={PERIODES.map((p) => ({ ...p }))}
        />
      </div>
      {chart}
      {history && drawable ? (
        <CpuLegend
          bucketMinutes={
            history && history.bucket_seconds > history.sample_seconds
              ? Math.round(history.bucket_seconds / 60)
              : null
          }
        />
      ) : null}
    </div>
  );
}

/**
 * La section Système, d'un seul tenant (sans carte par ressource) : la courbe du processeur
 * à gauche, mémoire et disques l'un sous l'autre à droite (empilés sur téléphone). Seul
 * export du module : `MetricsTab` le charge par un unique `React.lazy`.
 */
export default function SystemCharts({ cpu, fills }: { cpu: ResourceProps; fills: ResourceProps[] }) {
  // Deux disques (système et données, en production) font trois anneaux : plus petits et plus
  // serrés, pour que la colonne garde la hauteur de la carte du processeur (`CHART_HEIGHT`).
  const compact = fills.length > 2;
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <CpuHistoryCard {...cpu} />
      {/* Le bloc est centré dans sa colonne (large sur grand écran) ; ses lignes restent
          alignées entre elles, anneau sous anneau. */}
      <div className="flex items-center justify-center">
        <div
          className={cn(
            "flex w-fit max-w-full flex-col gap-6",
            compact ? "lg:gap-4" : "lg:gap-12",
          )}
        >
          {fills.map((f) => (
            <UsageRing key={f.label} {...f} compact={compact} />
          ))}
        </div>
      </div>
    </div>
  );
}
