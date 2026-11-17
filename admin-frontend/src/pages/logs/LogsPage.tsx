import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  DataTable,
  DataTablePagination,
  DataTableSelectFilter,
  DataTableToolbar,
  DetailItem,
  DetailList,
  PageContainer,
  PageHeader,
  SearchSelect,
  createDataTableColumnHelper,
  dataTableExpandColumn,
  formaterHorodatage,
  normaliser,
  normaliserRecherche,
  useDataTable,
  useListUrlState,
  useServerPagination,
} from "@etic-insa/ui";
import type { DataTableUnite } from "@etic-insa/ui";
import { useLogs, useLogFacets } from "../../hooks/useLogs";
import { RequirePermission } from "../../components/RequirePermission";
import { auditActionLabel } from "../../utils/auditActions";
import { MONO } from "../../utils/classes";
import type { LogEntry } from "../../types/api";

export function LogsPage() {
  return (
    <RequirePermission anyOf={["eticmembers.system.manage"]}>
      <LogsPageContent />
    </RequirePermission>
  );
}

const UNITE: DataTableUnite = { singulier: "événement", pluriel: "événements" };
// Pas de tri côté serveur : la clé n'existe que pour `useListUrlState`, jamais écrite dans l'URL.
const CLES_TRI = ["created_at"] as const;
const AUCUN: LogEntry[] = [];
const AUCUNE_ACTION: string[] = [];
const aide = createDataTableColumnHelper<LogEntry>();

// Le serveur ne trie pas le journal (du plus récent au plus ancien) : aucune colonne triable.
const COLONNES = aide.columns([
  dataTableExpandColumn<LogEntry>({
    libelleLigne: (log) => `Détail de l'événement du ${formaterHorodatage(log.created_at)}`,
  }),
  aide.accessor("created_at", {
    header: "Date",
    enableSorting: false,
    cell: ({ row }) => (
      <span className="whitespace-nowrap">{formaterHorodatage(row.original.created_at)}</span>
    ),
  }),
  aide.accessor((log) => log.actor_label, {
    id: "actor",
    header: "Acteur",
    enableSorting: false,
    cell: ({ row }) =>
      row.original.actor_label ?? (row.original.actor_member_id ? "Inconnu" : "—"),
  }),
  aide.accessor("action", {
    header: "Action",
    enableSorting: false,
    // Le code technique à la suite du libellé, pas en dessous : des lignes denses, pour qu'il
    // en tienne le plus possible à l'écran.
    cell: ({ row }) => (
      <>
        {auditActionLabel(row.original.action)}
        <span className={`${MONO} ml-2 text-muted-foreground`}>{row.original.action}</span>
      </>
    ),
  }),
  aide.accessor((log) => log.resource_label ?? log.resource_type, {
    id: "resource",
    header: "Ressource",
    enableSorting: false,
  }),
]);

function JsonValue({ libelle, value }: { libelle: string; value: unknown }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <figcaption className="text-sm font-medium">{libelle}</figcaption>
      <pre className={`${MONO} max-h-80 overflow-auto rounded-md bg-muted p-3`}>
        {JSON.stringify(value ?? {}, null, 2)}
      </pre>
    </figure>
  );
}

function LogDetail({ log }: { log: LogEntry }) {
  return (
    <div className="flex flex-col gap-4 py-2">
      <div className="grid gap-4 md:grid-cols-2">
        <JsonValue libelle="Ancienne valeur" value={log.old_value} />
        <JsonValue libelle="Nouvelle valeur" value={log.new_value} />
      </div>
      {/* Métadonnées secondaires, après les valeurs : en ligne et discrètes. */}
      <DetailList disposition="ligne">
        <DetailItem libelle="Acteur (id)">
          {log.actor_member_id ? <span className={MONO}>{log.actor_member_id}</span> : null}
        </DetailItem>
        <DetailItem libelle="Ressource">
          {log.resource_type}
          {log.resource_id ? (
            <>
              {" "}
              (id : <span className={MONO}>{log.resource_id}</span>)
            </>
          ) : null}
        </DetailItem>
        <DetailItem libelle="User-Agent">{log.user_agent}</DetailItem>
      </DetailList>
    </div>
  );
}

// Hors du composant : une fonction neuve à chaque rendu redessinerait la ligne dépliée.
const rendreDetail = (log: LogEntry) => <LogDetail log={log} />;

function LogsPageContent() {
  // Page, taille et filtres vivent dans l'URL : revenir en arrière retrouve le journal filtré.
  const [params, setParams] = useSearchParams();
  const liste = useListUrlState({
    params,
    onParamsChange: (p) => setParams(p, { replace: true }),
    clesTri: CLES_TRI,
    tri: "created_at",
    sens: "desc",
    limite: 50,
  });
  const { decalage: offset, limite: pageSize } = liste;
  const action = liste.filtre("action") || null;
  const resourceType = liste.filtre("ressource") || null;

  const logsQuery = useLogs({
    action: action ?? undefined,
    resource_type: resourceType ?? undefined,
    limit: pageSize,
    offset,
  });
  // Compteur et pagination de la page reçue ; un décalage au-delà du total ramène à la dernière
  // page.
  const page = useServerPagination({
    decalage: offset,
    limite: pageSize,
    onDecalageChange: liste.definirDecalage,
    onLimiteChange: liste.definirLimite,
    requete: logsQuery,
    unite: UNITE,
  });
  const facetsQuery = useLogFacets();
  const actions = facetsQuery.data?.actions ?? AUCUNE_ACTION;

  // Les actions sont connues d'avance (facettes) : la recherche se fait sur place, sur le
  // libellé comme sur le code, dans un index normalisé une fois.
  const actionIndex = useMemo(
    () =>
      actions.map((a) => ({ action: a, texte: `${normaliser(a)} ${normaliser(auditActionLabel(a))}` })),
    [actions],
  );
  const rechercherAction = (texte: string) => {
    const cherche = normaliserRecherche(texte);
    return Promise.resolve(
      actionIndex.filter((entree) => entree.texte.includes(cherche)).map((entree) => entree.action),
    );
  };

  const resourceTypeOptions = useMemo(
    () => (facetsQuery.data?.resource_types ?? []).map((t) => ({ valeur: t, libelle: t })),
    [facetsQuery.data?.resource_types],
  );

  const table = useDataTable({
    donnees: logsQuery.data?.items ?? AUCUN,
    colonnes: COLONNES,
    idLigne: (log) => log.id,
    uneSeuleLigneDepliee: true,
  });

  return (
    <PageContainer>
      <PageHeader titre="Logs" description="Journal des actions effectuées : qui, quoi et quand." />

      <div className="flex flex-col gap-4">
        <DataTableToolbar
          filtres={
            <>
              <SearchSelect<string>
                aria-label="Filtrer par action"
                placeholder="Filtrer par action"
                className="w-full sm:w-72"
                valeur={action}
                onValeurChange={(valeur) => liste.definirFiltre("action", valeur ?? "")}
                rechercher={rechercherAction}
                libelleElement={auditActionLabel}
                idElement={(a) => a}
                rendreOption={(a) => (
                  <span className="flex flex-col">
                    <span>{auditActionLabel(a)}</span>
                    <span className={`${MONO} text-muted-foreground`}>{a}</span>
                  </span>
                )}
                delai={0}
                vide="Aucune action."
                effacable
              />
              <DataTableSelectFilter
                libelle="Filtrer par type de ressource"
                libelleTous="Tous les types de ressource"
                valeur={resourceType}
                onValeurChange={(valeur) => liste.definirFiltre("ressource", valeur ?? "")}
                options={resourceTypeOptions}
              />
            </>
          }
          filtresActifs={liste.filtresActifs}
          onReinitialiser={liste.reinitialiserFiltres}
          compteur={page.compteur}
        />

        <DataTable
          table={table}
          libelle="Journal des événements"
          // En échec, le bandeau d'erreur s'affiche et l'état vide se tait.
          requete={logsQuery}
          lignesChargement={pageSize}
          vide="Aucun événement pour ces critères."
          unite={UNITE}
          rendreDetail={rendreDetail}
        />

        {page.pagination ? <DataTablePagination {...page.pagination} /> : null}
      </div>
    </PageContainer>
  );
}
