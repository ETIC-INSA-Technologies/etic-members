import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  DataTable,
  DataTableCellLink,
  DataTableColumnHeader,
  DataTablePagination,
  DataTableSelectFilter,
  DataTableToolbar,
  DataTableViewOptions,
  PageContainer,
  PageHeader,
  createDataTableColumnHelper,
  dataTableSelectionColumn,
  formaterDate,
  formaterDateHeure,
  formaterTelephone,
  useColumnPrefs,
  useDataTable,
  useListUrlState,
  usePersistedState,
  useServerPagination,
  useServerSorting,
} from "@etic-insa/ui";
import type { DataTableColumnDef, DataTableUnite, RowSelectionState } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { useMembers } from "../../hooks/useMembers";
import { useGroups } from "../../hooks/useGroups";
import { membersApi } from "../../api/members";
import { BoolBadge, MemberStatusBadge, SuperadminBadge } from "../../components/MemberBadges";
import { PermissionGate } from "../../components/PermissionGate";
import { compteurOuBarre } from "../../components/Skeletons";
import { memberDisplayName } from "../../utils/memberName";
import { MemberBulkActions } from "./MemberBulkActions";
import { MemberFormModal } from "./MemberFormModal";
import { GENDER_LABELS, MEMBER_STATUS_OPTIONS } from "../../types/api";
import type {
  AccountType,
  Member,
  MemberBulkFilters,
  MemberStatus,
} from "../../types/api";

/** Columns the user can add next to the always-present name (or role). */
interface OptionalColumn {
  key: string;
  label: string;
  render: (m: Member) => ReactNode;
  /** Sorting is server-side: opt out when the backend has no such entry in `SORTABLE_FIELDS`. */
  sortable?: boolean;
}

const MONO = "font-mono text-xs";

// Every column is optional and reorderable — only the name is fixed.
const OPTIONAL_COLUMNS: OptionalColumn[] = [
  { key: "first_name", label: "Prénom", render: (m) => m.first_name || "—" },
  { key: "last_name", label: "Nom de famille", render: (m) => m.last_name || "—" },
  {
    key: "gender",
    label: "Civilité",
    render: (m) => (m.gender ? GENDER_LABELS[m.gender] : "—"),
  },
  { key: "email", label: "E-mail", render: (m) => m.email },
  {
    key: "current_positions",
    label: "Poste",
    // Trié côté serveur comme les autres : le poste de l'année de mandat en cours, par ordre
    // alphabétique. Les membres sans poste ferment la liste dans les deux sens (services/members).
    render: (m) => (m.current_positions.length > 0 ? m.current_positions.join(", ") : "—"),
  },
  { key: "status", label: "Statut", render: (m) => <MemberStatusBadge status={m.status} /> },
  {
    key: "email_verified",
    label: "E-mail vérifié",
    render: (m) => <BoolBadge value={m.email_verified} trueLabel="Vérifié" falseLabel="Non vérifié" />,
  },
  { key: "phone", label: "Téléphone", render: (m) => formaterTelephone(m.phone) || "—" },
  { key: "birth_date", label: "Date de naissance", render: (m) => formaterDate(m.birth_date) },
  {
    key: "hubspot_id",
    label: "ID HubSpot",
    sortable: false,
    render: (m) => (m.hubspot_id ? <span className={MONO}>{m.hubspot_id}</span> : "—"),
  },
  {
    key: "slack_id",
    label: "ID Slack",
    sortable: false,
    render: (m) => (m.slack_id ? <span className={MONO}>{m.slack_id}</span> : "—"),
  },
  { key: "created_at", label: "Création du compte", render: (m) => formaterDateHeure(m.created_at) },
  {
    key: "last_login_at",
    label: "Dernière connexion",
    render: (m) => formaterDateHeure(m.last_login_at, "Jamais"),
  },
];

const ALL_KEYS = OPTIONAL_COLUMNS.map((c) => c.key);

/** Sort keys read back from the URL (the backend's `SORT_KEYS`): the primary column, then every
 *  sortable optional one. Anything else in `?tri=` falls back to the default order. */
const SORT_KEYS = [
  "name",
  "role",
  ...OPTIONAL_COLUMNS.filter((c) => c.sortable !== false).map((c) => c.key),
];
// Shown by default: how to reach them (e-mail), what they do (poste), where they stand
// (statut) and whether the account is used (dernière connexion). Civilité and date de
// naissance, rarely filled at creation, were mostly columns of dashes: they are opt-in, like
// the external IDs. The list API carries no groups, hence no groups column.
// Members who already customised their columns keep their stored choice (useColumnPrefs).
const DEFAULT_VISIBLE = ["email", "current_positions", "status", "last_login_at"];

/** Statut affiché à la première visite et après « Réinitialiser ». */
const DEFAULT_STATUS: MemberStatus = "active";

// Functional accounts have no person identity: their role is the primary column, so
// the name/person-specific columns are neither offered nor selectable for that tab.
const FUNCTIONAL_HIDDEN_KEYS = new Set([
  "first_name",
  "last_name",
  "gender",
  "phone",
  "birth_date",
  "current_positions",
  "hubspot_id",
  "slack_id",
]);

/** "" = tous les statuts. Garde-fou de la valeur relue du stockage, qui peut dater. */
const STATUS_FILTERS: (MemberStatus | "")[] = ["", "active", "alumni", "disabled"];

function isStatusFilter(value: unknown): value is MemberStatus | "" {
  return typeof value === "string" && (STATUS_FILTERS as string[]).includes(value);
}

const STATUS_OPTIONS = MEMBER_STATUS_OPTIONS.map(({ value, label }) => ({
  valeur: value,
  libelle: label,
}));

// Toujours en tête, hors préférences : la case de sélection, puis le nom (ou le rôle).
const LEADING_PERSON = ["select", "name"];
const LEADING_FUNCTIONAL = ["select", "role"];

const AUCUN: Member[] = [];
const aide = createDataTableColumnHelper<Member>();

interface MemberListViewProps {
  /** Fixed account type this view lists and creates. */
  accountType: AccountType;
  title: string;
  subtitle?: string;
  createLabel: string;
  /** Extra header buttons, rendered before "Ajouter" (e.g. the CSV import on the persons tab). */
  extraActions?: ReactNode;
  /** Ghost rows while the first page loads; by default the page size, which a list as long
   *  as the persons' fills. A list short by nature passes its typical length instead. */
  loadingRows?: number;
}

/**
 * Shared, filterable member table. Persons and functional accounts each render
 * this with a fixed ``accountType`` so the two kinds stay in separate tabs.
 */
export function MemberListView({
  accountType,
  title,
  subtitle,
  createLabel,
  extraActions,
  loadingRows,
}: MemberListViewProps) {
  // Search, group, sort and page live in the URL: opening a member then going back finds the
  // list as it was left (a link or a reload too).
  const [params, setParams] = useSearchParams();
  const liste = useListUrlState({
    params,
    onParamsChange: (p) => setParams(p, { replace: true }),
    clesTri: SORT_KEYS,
    tri: "created_at",
    sens: "desc",
  });
  const { decalage: offset, limite: pageSize, definirDecalage: setOffset } = liste;
  const search = liste.filtre("recherche");
  const group = liste.filtre("groupe");
  // Only active members on a first visit — after that, the last chosen status wins: an admin
  // working through the alumni should not have to re-pick the filter on every page load.
  // Per account type, like the columns, since the two tabs are used for different jobs.
  const [status, setStatus] = usePersistedState<MemberStatus | "">(
    `member-status-filter:${accountType}`,
    DEFAULT_STATUS,
    { accepter: isStatusFilter },
  );
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [toutSelectionne, setToutSelectionne] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  // Bulk actions are all "manage" ones: a read-only viewer gets no checkbox column at all.
  const canManage = hasPermission("eticmembers.members.manage");

  const groupsQuery = useGroups();
  const queryClient = useQueryClient();

  // A functional account has no name — its primary column is the role.
  const isFunctional = accountType === "functional";
  const noun = isFunctional ? "compte" : "membre";
  const unite: DataTableUnite = { singulier: noun, pluriel: `${noun}s` };

  // The list's filters, built once: the same object feeds the list and the bulk actions on
  // « tous les éléments » (sent to the server instead of ids), and resets the selection.
  const filters: MemberBulkFilters = useMemo(
    () => ({
      account_type: accountType,
      search: search || undefined,
      status: status || undefined,
      group: group || undefined,
    }),
    [accountType, search, status, group],
  );
  const membersQuery = useMembers({
    ...filters,
    sort_by: liste.tri,
    sort_dir: liste.sens,
    limit: pageSize,
    offset,
  });
  const pageItems = membersQuery.data?.items ?? AUCUN;
  // Compteur et pagination de la page reçue ; un décalage au-delà du total (lien vers une page
  // qui n'existe plus, suppression qui vide la dernière) ramène à la dernière page.
  const page = useServerPagination({
    decalage: offset,
    limite: pageSize,
    onDecalageChange: setOffset,
    onLimiteChange: liste.definirLimite,
    requete: membersQuery,
    unite,
  });

  // Selection is scoped to the rows on screen (server-side paging): any change of filter, sort
  // or page makes it stale, so drop it — « tous les éléments » too.
  useEffect(() => {
    // Rien à vider : même objet, pas de rendu de plus.
    setSelection((s) => (Object.keys(s).length > 0 ? {} : s));
    setToutSelectionne(false);
  }, [filters, liste.tri, liste.sens, offset, pageSize]);

  const availableKeys = useMemo(
    () => ALL_KEYS.filter((k) => !isFunctional || !FUNCTIONAL_HIDDEN_KEYS.has(k)),
    [isFunctional],
  );
  // Per account type, so each tab keeps its own layout.
  const { optionsTableau } = useColumnPrefs({
    cle: `member-columns:${accountType}`,
    colonnes: ALL_KEYS,
    visiblesParDefaut: DEFAULT_VISIBLE,
    disponibles: availableKeys,
    fixesEnTete: isFunctional ? LEADING_FUNCTIONAL : LEADING_PERSON,
  });

  const colonnes = useMemo(() => {
    // Des accesseurs, même si le serveur trie : sans eux, TanStack tient la colonne pour non triable.
    const primary: DataTableColumnDef<Member> = aide.accessor((m): unknown => memberDisplayName(m), {
      id: isFunctional ? "role" : "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} libelle={isFunctional ? "Rôle" : "Nom"} />
      ),
      meta: { libelle: isFunctional ? "Rôle" : "Nom" },
      enableHiding: false,
      // Un vrai lien : le clic de ligne n'est qu'un raccourci à la souris.
      cell: ({ row }) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <DataTableCellLink href={`/members/${row.original.id}`}>
            {memberDisplayName(row.original)}
          </DataTableCellLink>
          {row.original.is_superadmin ? <SuperadminBadge /> : null}
        </span>
      ),
    });
    const optional = OPTIONAL_COLUMNS.filter((c) => availableKeys.includes(c.key)).map(
      (c): DataTableColumnDef<Member> =>
        aide.accessor((m): unknown => m[c.key as keyof Member], {
          id: c.key,
          header:
            c.sortable === false
              ? c.label
              : ({ column }) => <DataTableColumnHeader column={column} libelle={c.label} />,
          meta: { libelle: c.label },
          enableSorting: c.sortable !== false,
          cell: ({ row }) => c.render(row.original),
        }),
    );
    // Every row can be checked, one's own account and protected members included: each bulk
    // action then refuses what it cannot do, and says why (MemberBulkActions).
    return [
      ...(canManage
        ? [
            dataTableSelectionColumn<Member>({
              libelleLigne: (m) => `Sélectionner ${memberDisplayName(m)}`,
              libelleTout: `Sélectionner tous les ${noun}s de la page`,
            }),
          ]
        : []),
      primary,
      ...optional,
    ];
  }, [availableKeys, canManage, isFunctional, noun]);

  const table = useDataTable({
    donnees: pageItems,
    colonnes,
    idLigne: (m) => m.id,
    // Pas de « sans tri » : l'ordre par défaut de la liste reprend (première page, comme tout tri).
    ...useServerSorting(liste),
    ...optionsTableau,
    selection,
    onSelectionChange: setSelection,
    // « Sélectionner les N éléments » : the list's total — what each action really changes
    // (exclusions, members already in the status) is told by its own preview.
    total: membersQuery.data?.total,
    toutSelectionne,
    onToutSelectionneChange: setToutSelectionne,
  });

  const selectedMembers = pageItems.filter((m) => selection[m.id]);
  // « Tous » only counts once the table confirms it (the page still entirely checked).
  const allMatching = table.options.meta?.toutSelectionne === true;

  const createMutation = useMutation({
    mutationFn: membersApi.create,
    onSuccess: () => {
      setShowCreate(false);
      queryClient.invalidateQueries({ queryKey: ["members"] });
    },
  });

  // The status is not in the URL (a remembered preference, see above): counted on its own, and
  // only when it departs from its default — « Réinitialiser » brings it back there.
  const activeFilterCount = liste.filtresActifs + (status !== DEFAULT_STATUS ? 1 : 0);
  const { compteur, barre: barreCompteur } = compteurOuBarre(membersQuery.isLoading, page.compteur);

  return (
    <PageContainer>
      <PageHeader
        titre={title}
        description={subtitle}
        actions={
          <PermissionGate permission="eticmembers.members.manage">
            {extraActions}
            <Button onClick={() => setShowCreate(true)}>
              <PlusIcon data-icon="inline-start" />
              {createLabel}
            </Button>
          </PermissionGate>
        }
      />

      <div className="flex flex-col gap-4">
        <DataTableToolbar
          recherche={{
            valeur: liste.recherche,
            onValeurChange: liste.saisirRecherche,
            placeholder: isFunctional
              ? "Rechercher rôle, e-mail…"
              : "Rechercher nom, prénom, e-mail…",
          }}
          filtres={
            <>
              <DataTableSelectFilter
                libelle="Filtrer par statut"
                libelleTous="Tous les statuts"
                valeur={status || null}
                onValeurChange={(valeur) => {
                  setStatus((valeur ?? "") as MemberStatus | "");
                  setOffset(0);
                }}
                options={STATUS_OPTIONS}
              />
              <DataTableSelectFilter
                libelle="Filtrer par groupe"
                libelleTous="Tous les groupes"
                valeur={group || null}
                onValeurChange={(valeur) => liste.definirFiltre("groupe", valeur ?? "")}
                options={(groupsQuery.data?.items ?? []).map((g) => ({
                  valeur: g.code,
                  libelle: g.name,
                }))}
              />
            </>
          }
          filtresActifs={activeFilterCount}
          onReinitialiser={() => {
            setStatus(DEFAULT_STATUS);
            liste.reinitialiserFiltres();
          }}
          compteur={compteur}
        >
          {barreCompteur}
          <DataTableViewOptions table={table} />
        </DataTableToolbar>

        <DataTable
          table={table}
          libelle={title}
          requete={membersQuery}
          lignesChargement={loadingRows ?? pageSize}
          vide="Aucun compte ne correspond à ces critères."
          unite={unite}
          onActiverLigne={(m) => navigate(`/members/${m.id}`)}
        />

        {page.pagination ? <DataTablePagination {...page.pagination} /> : null}
      </div>

      {canManage ? (
        <MemberBulkActions
          table={table}
          unite={unite}
          noun={noun}
          filters={filters}
          selected={selectedMembers}
          allMatching={allMatching}
          groupName={(code) => groupsQuery.data?.items.find((g) => g.code === code)?.name ?? code}
          onDeselect={(ids) => table.options.meta?.deselectionner(ids)}
          onDone={(action, target) => {
            setSelection({});
            setToutSelectionne(false);
            if (!("ids" in target)) {
              // Every listed member may have left the list: back to the first page.
              setOffset(0);
            } else if (
              // The whole page left the list (deleted, or out of the status filter): step back
              // rather than land on an empty page past the end.
              (action === "delete" || status !== "") &&
              offset > 0 &&
              target.ids.length >= pageItems.length
            ) {
              setOffset(Math.max(0, offset - pageSize));
            }
          }}
        />
      ) : null}

      {showCreate ? (
        <MemberFormModal
          mode="create"
          defaultAccountType={accountType}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutateAsync(values)}
        />
      ) : null}
    </PageContainer>
  );
}
