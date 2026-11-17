import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  CopyButton,
  DataTable,
  DataTableBulkActions,
  DataTablePagination,
  DataTableSelectFilter,
  DataTableToolbar,
  ErrorBanner,
  StatusBadge,
  createDataTableColumnHelper,
  dataTableExpandColumn,
  dataTableSelectionColumn,
  dataTableActionsColumn,
  formaterHorodatage,
  useDataTable,
  useListUrlState,
  useServerPagination,
} from "@etic-insa/ui";
import type { DataTableUnite, RowSelectionState, StatusTon } from "@etic-insa/ui";
import { CheckIcon } from "lucide-react";
import { compteurOuBarre } from "../../components/Skeletons";
import { useServerEvents } from "../../hooks/useSystem";
import { systemApi } from "../../api/system";
import { MONO } from "../../utils/classes";
import type { ServerEvent, ServerEventLevel } from "../../types/api";

const LEVEL_LABELS: Record<ServerEventLevel, string> = {
  warning: "Avertissement",
  error: "Erreur",
  critical: "Critique",
};

/**
 * Lignes fantômes pendant le chargement. Pas la taille de la page (50) : il y a d'ordinaire
 * aucune ou quelques erreurs ouvertes, et 50 lignes fantômes faisaient s'effondrer la page en
 * un état vide de la hauteur de trois lignes environ.
 */
const LIGNES_CHARGEMENT = 3;

const LEVEL_TON: Record<ServerEventLevel, StatusTon> = {
  warning: "warning",
  error: "destructive",
  critical: "destructive",
};

const LEVEL_OPTIONS = (Object.keys(LEVEL_LABELS) as ServerEventLevel[]).map((level) => ({
  valeur: level,
  libelle: LEVEL_LABELS[level],
}));

type StatusFilter = "all" | "open" | "resolved";

/** Valeurs de `?statut=` : « Non résolues », l'état par défaut, n'est jamais écrit. */
const STATUS_PARAMS = { all: "toutes", resolved: "resolues" } as const;

// Pas de tri côté serveur : la clé n'existe que pour `useListUrlState`, jamais écrite dans l'URL.
const CLES_TRI = ["created_at"] as const;
// `tab` désigne l'onglet de la page /server (ServerPage) : ni filtre ni disposition, la
// réinitialisation des filtres le garde.
const PARAMS_VUE = ["tab"] as const;

// « Toutes » est l'entrée sans filtre du Select ; « Non résolues » reste l'état par défaut.
const STATUS_OPTIONS = [
  { valeur: "open", libelle: "Non résolues" },
  { valeur: "resolved", libelle: "Résolues" },
];

const UNITE: DataTableUnite = { singulier: "erreur", pluriel: "erreurs" };
const AUCUNE: ServerEvent[] = [];
const aide = createDataTableColumnHelper<ServerEvent>();

/** Flatten a server event into a plain-text block suitable for pasting into a
 * ticket or a message. Omits fields that are empty. */
function formatEventForCopy(evt: ServerEvent): string {
  const lines = [
    `Date : ${formaterHorodatage(evt.created_at)}`,
    `Niveau : ${LEVEL_LABELS[evt.level] ?? evt.level}`,
    `Source : ${evt.source}`,
    `Message : ${evt.message}`,
  ];
  if (evt.path) {
    lines.push(
      `Requête : ${evt.http_method ?? ""} ${evt.path}${
        evt.status_code ? ` → ${evt.status_code}` : ""
      }`.trim(),
    );
  }
  if (evt.detail) lines.push("", "Détail :", evt.detail);
  if (evt.context) lines.push("", "Contexte :", JSON.stringify(evt.context, null, 2));
  lines.push("", `Identifiant : ${evt.id}`);
  return lines.join("\n");
}

function Bloc({ libelle, children }: { libelle: string; children: string }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <figcaption className="text-sm font-medium">{libelle}</figcaption>
      {/* Retour à la ligne : un message long se lirait sinon par défilement sur un téléphone. */}
      <pre
        className={`${MONO} max-h-80 overflow-auto rounded-md bg-muted p-3 break-words whitespace-pre-wrap`}
      >
        {children}
      </pre>
    </figure>
  );
}

/** Détail d'une erreur, sous sa ligne dépliée. */
function EventDetail({ evt }: { evt: ServerEvent }) {
  return (
    <div className="flex flex-col gap-3 py-2 text-sm whitespace-normal">
      {evt.path ? (
        <p className="text-muted-foreground">
          Requête :{" "}
          <span className={MONO}>
            {evt.http_method} {evt.path}
            {evt.status_code ? ` · ${evt.status_code}` : ""}
          </span>
        </p>
      ) : null}
      {evt.detail ? <Bloc libelle="Détail">{evt.detail}</Bloc> : null}
      {evt.context ? <Bloc libelle="Contexte">{JSON.stringify(evt.context, null, 2)}</Bloc> : null}
      {evt.resolved && evt.resolved_at ? (
        <p className="text-muted-foreground">
          Résolue le {formaterHorodatage(evt.resolved_at)}
          {evt.resolved_by_label ? ` par ${evt.resolved_by_label}` : ""}
        </p>
      ) : null}
      <p className="text-muted-foreground">
        Identifiant : <span className={MONO}>{evt.id}</span>
      </p>
    </div>
  );
}

// Hors du composant : une fonction neuve à chaque rendu redessinerait la ligne dépliée.
const rendreDetail = (evt: ServerEvent) => <EventDetail evt={evt} />;

const RESOLVE_KEY = ["resolve-server-event"];

/** « Résoudre » / « Rouvrir » d'une ligne : seule la ligne visée attend la réponse. Il lit
 * lui-même l'état de la mutation, pour que les colonnes du tableau n'en dépendent pas (des
 * colonnes neuves redessineraient toutes les lignes à chaque clic). */
function ResolveButton({
  evt,
  onToggle,
}: {
  evt: ServerEvent;
  onToggle: (vars: { id: string; resolved: boolean }) => void;
}) {
  const pending =
    useIsMutating({
      mutationKey: RESOLVE_KEY,
      predicate: (m) => (m.state.variables as { id: string } | undefined)?.id === evt.id,
    }) > 0;
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() => onToggle({ id: evt.id, resolved: !evt.resolved })}
    >
      {evt.resolved ? "Rouvrir" : "Résoudre"}
    </Button>
  );
}

export function ErrorsTab() {
  // Page, taille, recherche et filtres vivent dans l'URL, à côté de `?tab=errors` qu'ils
  // gardent ; ServerPage repart de `?tab=` seul en changeant d'onglet.
  const [params, setParams] = useSearchParams();
  const liste = useListUrlState({
    params,
    onParamsChange: (p) => setParams(p, { replace: true }),
    clesTri: CLES_TRI,
    tri: "created_at",
    sens: "desc",
    limite: 50,
    vue: PARAMS_VUE,
  });
  const { decalage: offset, limite: pageSize } = liste;
  const rawLevel = liste.filtre("niveau");
  const level = (Object.hasOwn(LEVEL_LABELS, rawLevel) ? rawLevel : "") as "" | ServerEventLevel;
  const source = liste.filtre("recherche");
  const rawStatus = liste.filtre("statut");
  const status: StatusFilter =
    rawStatus === STATUS_PARAMS.all
      ? "all"
      : rawStatus === STATUS_PARAMS.resolved
        ? "resolved"
        : "open";
  const [selection, setSelection] = useState<RowSelectionState>({});
  const queryClient = useQueryClient();

  const eventsQuery = useServerEvents({
    level: level || undefined,
    source: source || undefined,
    resolved: status === "all" ? undefined : status === "resolved",
    limit: pageSize,
    offset,
  });
  const items = eventsQuery.data?.items ?? AUCUNE;
  // Compteur et pagination de la page reçue ; un décalage au-delà du total ramène à la dernière
  // page.
  const page = useServerPagination({
    decalage: offset,
    limite: pageSize,
    onDecalageChange: liste.definirDecalage,
    onLimiteChange: liste.definirLimite,
    requete: eventsQuery,
    unite: UNITE,
    feminin: true,
  });

  // Selection is scoped to the rows currently on screen (server-side paging), so a
  // filter/page change makes a stale selection meaningless — drop it.
  useEffect(() => {
    setSelection((s) => (Object.keys(s).length > 0 ? {} : s));
  }, [level, source, status, offset, pageSize]);

  const resolveMutation = useMutation({
    mutationKey: RESOLVE_KEY,
    mutationFn: ({ id, resolved }: { id: string; resolved: boolean }) =>
      systemApi.resolveEvent(id, resolved),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["server-events"] });
      // The metrics tab shows open-incident counts — keep them in sync.
      queryClient.invalidateQueries({ queryKey: ["system-metrics"] });
    },
  });

  const bulkResolveMutation = useMutation({
    mutationFn: (ids: string[]) => systemApi.bulkResolveEvents(ids, true),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["server-events"] });
      queryClient.invalidateQueries({ queryKey: ["system-metrics"] });
      setSelection({});
    },
  });

  const resolve = resolveMutation.mutate;

  const colonnes = useMemo(
    () =>
      aide.columns([
        dataTableSelectionColumn<ServerEvent>({
          libelleLigne: (evt) => `Sélectionner l'erreur du ${formaterHorodatage(evt.created_at)}`,
          libelleTout: "Sélectionner toutes les erreurs de la page",
        }),
        dataTableExpandColumn<ServerEvent>({
          libelleLigne: (evt) => `Détail de l'erreur du ${formaterHorodatage(evt.created_at)}`,
        }),
        aide.accessor("created_at", {
          header: "Date",
          enableSorting: false,
          cell: ({ row }) => formaterHorodatage(row.original.created_at),
        }),
        aide.accessor("level", {
          header: "Niveau",
          enableSorting: false,
          cell: ({ row }) => (
            <StatusBadge ton={LEVEL_TON[row.original.level] ?? "neutral"}>
              {LEVEL_LABELS[row.original.level] ?? row.original.level}
            </StatusBadge>
          ),
        }),
        aide.accessor("source", {
          header: "Source",
          enableSorting: false,
          cell: ({ row }) => <Badge variant="secondary">{row.original.source}</Badge>,
        }),
        aide.accessor("message", {
          header: "Message",
          enableSorting: false,
          meta: { className: "min-w-64 whitespace-normal" },
        }),
        aide.accessor("resolved", {
          header: "Statut",
          enableSorting: false,
          cell: ({ row }) =>
            row.original.resolved ? (
              <span className="text-muted-foreground">
                Résolue
                {row.original.resolved_by_label ? ` · ${row.original.resolved_by_label}` : ""}
              </span>
            ) : (
              <StatusBadge ton="destructive">Ouverte</StatusBadge>
            ),
        }),
        // Pas de bouton « Détails » : cliquer la ligne l'ouvre déjà. La copie est à portée
        // sans déplier la ligne.
        dataTableActionsColumn<ServerEvent>({
          actions: (evt) => (
            <>
              <CopyButton valeur={formatEventForCopy(evt)} libelle="Copier l'erreur" />
              <ResolveButton evt={evt} onToggle={resolve} />
            </>
          ),
        }),
      ]),
    [resolve],
  );

  const table = useDataTable({
    donnees: items,
    colonnes,
    idLigne: (evt) => evt.id,
    selection,
    onSelectionChange: setSelection,
    uneSeuleLigneDepliee: true,
  });

  const selectedIds = items.filter((evt) => selection[evt.id]).map((evt) => evt.id);
  // La barre en attendant les nombres ; les lignes fantômes du tableau annoncent déjà le
  // chargement.
  const { compteur, barre: barreCompteur } = compteurOuBarre(eventsQuery.isLoading, page.compteur);

  return (
    <div className="flex flex-col gap-4">
      <ErrorBanner erreur={resolveMutation.isError ? resolveMutation.error : null} />
      <ErrorBanner erreur={bulkResolveMutation.isError ? bulkResolveMutation.error : null} />

      <DataTableToolbar
        recherche={{
          valeur: liste.recherche,
          onValeurChange: liste.saisirRecherche,
          placeholder: "Filtrer par source (ex. backup, exception)",
          libelle: "Filtrer par source",
        }}
        filtres={
          <>
            <DataTableSelectFilter
              libelle="Filtrer par niveau"
              libelleTous="Tous les niveaux"
              valeur={level || null}
              onValeurChange={(valeur) => liste.definirFiltre("niveau", valeur ?? "")}
              options={LEVEL_OPTIONS}
            />
            <DataTableSelectFilter
              libelle="Filtrer par statut"
              libelleTous="Toutes"
              valeur={status === "all" ? null : status}
              onValeurChange={(valeur) =>
                liste.definirFiltre(
                  "statut",
                  valeur === "open"
                    ? ""
                    : STATUS_PARAMS[valeur === "resolved" ? "resolved" : "all"],
                )
              }
              options={STATUS_OPTIONS}
            />
          </>
        }
        // Le statut par défaut (« Non résolues ») n'est pas écrit dans l'URL : il ne compte pas.
        filtresActifs={liste.filtresActifs}
        onReinitialiser={liste.reinitialiserFiltres}
        compteur={compteur}
      >
        {barreCompteur}
      </DataTableToolbar>

      <DataTable
        table={table}
        libelle="Erreurs du serveur"
        requete={eventsQuery}
        lignesChargement={LIGNES_CHARGEMENT}
        vide="Aucune erreur pour ces critères."
        unite={UNITE}
        feminin
        rendreDetail={rendreDetail}
      />

      {page.pagination ? <DataTablePagination {...page.pagination} /> : null}

      <DataTableBulkActions table={table} unite={UNITE} feminin>
        <Button
          size="sm"
          disabled={bulkResolveMutation.isPending}
          onClick={() => bulkResolveMutation.mutate(selectedIds)}
        >
          <CheckIcon data-icon="inline-start" />
          Résoudre la sélection
        </Button>
      </DataTableBulkActions>
    </div>
  );
}
