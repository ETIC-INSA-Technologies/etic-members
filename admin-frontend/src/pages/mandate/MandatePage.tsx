import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  ConfirmDialog,
  DataTable,
  DataTableCellLink,
  DataTableColumnHeader,
  DataTablePagination,
  DataTableSelectFilter,
  DataTableToolbar,
  DeleteButton,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  PageContainer,
  PageHeader,
  QueryBoundary,
  QueryErrorBanner,
  SectionCard,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  createDataTableColumnHelper,
  dataTableActionsColumn,
  useDataTable,
} from "@etic-insa/ui";
import type { DataTableUnite, PaginationState, SortingState } from "@etic-insa/ui";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useCurrentOfficers, useMandatesByYear, useMandateYears } from "../../hooks/useMandate";
import { usePoles } from "../../hooks/usePoles";
import { usePositions } from "../../hooks/usePositions";
import { useGroups } from "../../hooks/useGroups";
import { mandateApi } from "../../api/mandate";
import { BoardBadge } from "../../components/MemberBadges";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import {
  SkeletonInline,
  SkeletonLine,
  SkeletonZone,
  compteurOuBarre,
} from "../../components/Skeletons";
import { MandateFormModal } from "./MandateFormModal";
import type { MandateFormValues } from "./MandateFormModal";
import { getCurrentMandateYear } from "../../utils/mandateYear";
import { useAuth } from "../../auth/AuthContext";
import { personDisplayName } from "../../utils/memberName";
import { MANDATE_TYPE_LABELS } from "../../types/api";
import type { MandateListItem, Officer } from "../../types/api";

export function MandatePage() {
  return (
    <RequirePermission anyOf={["eticmembers.org.read"]}>
      <MandatePageContent />
    </RequirePermission>
  );
}

/**
 * One officer of the current board, as a tile: the whole tile links to the member's page
 * (border, hover background and chevron say so); a vacant post is a dashed tile, no link.
 */
function OfficerItem({ titre, officer }: { titre: string; officer: Officer | null }) {
  const contenu = (
    <ItemContent className="min-w-0 gap-0.5">
      <ItemDescription>{titre}</ItemDescription>
      <ItemTitle
        className={
          officer
            ? "line-clamp-2 text-lg font-semibold break-words"
            : "text-lg font-normal text-muted-foreground"
        }
      >
        {officer ? personDisplayName(officer) : "Non défini"}
      </ItemTitle>
    </ItemContent>
  );
  return (
    <li>
      {officer ? (
        <Item
          variant="outline"
          className="h-full"
          render={<Link to={`/members/${officer.member_id}`} />}
        >
          {contenu}
          <ItemActions>
            <ChevronRightIcon
              aria-hidden
              className="size-5 text-muted-foreground transition-transform group-hover/item:translate-x-0.5 group-hover/item:text-foreground"
            />
          </ItemActions>
        </Item>
      ) : (
        <Item variant="outline" className="h-full border-dashed">
          {contenu}
        </Item>
      )}
    </li>
  );
}

/** Les trois postes du bureau : côte à côte, empilés sur téléphone. */
const GRILLE_BUREAU = "grid gap-3 sm:grid-cols-3";
const POSTES_BUREAU = ["president", "treasurer", "secretary_general"] as const;

/**
 * Le bureau pendant son chargement : les trois tuiles dans la vraie grille, chacune avec
 * l'intitulé de son poste et, à la place du nom (`text-lg`), une barre.
 */
function OfficersSkeleton() {
  return (
    <SkeletonZone className={GRILLE_BUREAU}>
      {POSTES_BUREAU.map((poste) => (
        <Item key={poste} variant="outline" className="h-full">
          <ItemContent className="min-w-0 gap-0.5">
            <ItemDescription>{MANDATE_TYPE_LABELS[poste]}</ItemDescription>
            {/* La ligne d'un `text-lg` : 28 px. */}
            <SkeletonLine hauteur="h-7" barre="h-5 w-40 max-w-full" />
          </ItemContent>
        </Item>
      ))}
    </SkeletonZone>
  );
}

/**
 * Short introduction shown before entering the handover utility: states which mandate
 * year is current and which one is about to be prepared, and asks to proceed.
 */
function HandoverIntroDialog({
  currentYear,
  ouvert,
  onOuvertChange,
  onConfirm,
}: {
  currentYear: string;
  ouvert: boolean;
  onOuvertChange: (ouvert: boolean) => void;
  onConfirm: () => void;
}) {
  const nextYear = `${Number(currentYear.split("-")[0]) + 1}-${Number(currentYear.split("-")[1]) + 1}`;
  return (
    <ConfirmDialog
      ouvert={ouvert}
      onOuvertChange={onOuvertChange}
      titre="Utilitaire de passation"
      destructif={false}
      libelleConfirmer="Poursuivre"
      description={
        <>
          Cet utilitaire permet de préparer la passation en indiquant pour chaque membre s'il
          reste dans la structure et le poste qu'il occupera. Il est possible de revenir en
          arrière pour corriger les informations avant de confirmer la passation. Rien n'est
          enregistré avant la confirmation finale.
        </>
      }
      onConfirmer={onConfirm}
    >
      <p className="text-sm">
        Année de mandat actuelle : <strong>{currentYear}</strong>
        <br />
        Année de mandat à préparer : <strong>{nextYear}</strong>
      </p>
    </ConfirmDialog>
  );
}

const DEFAULT_SORT: SortingState = [{ id: "name", desc: false }];
const PREMIERE_PAGE: PaginationState = { pageIndex: 0, pageSize: 25 };

/** Lignes fantômes du tableau des mandats : une année en compte une vingtaine. */
const LIGNES_CHARGEMENT = 20;

const AUCUN: MandateListItem[] = [];
const UNITE: DataTableUnite = { singulier: "mandat", pluriel: "mandats" };
const aide = createDataTableColumnHelper<MandateListItem>();

function MandatePageContent() {
  const officersQuery = useCurrentOfficers();
  const mandateYearsQuery = useMandateYears();
  const polesQuery = usePoles();
  const positionsQuery = usePositions();
  const groupsQuery = useGroups();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.org.manage");
  // The handover utility creates mandates AND schedules member status changes, so it is
  // gated on both domain permissions (mirrors the backend guard).
  const canHandover = canManage && hasPermission("eticmembers.members.manage");
  const [showHandoverIntro, setShowHandoverIntro] = useState(false);

  // Mandates store the pole *code*; show its human label (fall back to the code).
  const poleNameByCode = useMemo(
    () => new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name])),
    [polesQuery.data],
  );

  // Un mandat n'a pas de groupes en propre : il hérite de ceux du poste occupé. On joint donc
  // la ligne à son poste (par `position_id`) pour connaître les groupes qu'elle accorde.
  const groupCodesByPositionId = useMemo(
    () => new Map((positionsQuery.data?.items ?? []).map((p) => [p.id, p.groups])),
    [positionsQuery.data],
  );

  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const [tri, setTri] = useState<SortingState>(DEFAULT_SORT);
  // "" = tous les groupes ; sinon le code d'un groupe accordé par le poste du mandat.
  const [group, setGroup] = useState("");
  // Contrôlée pour revenir en page 1 quand l'année change (filtre et tri y ramènent seuls).
  const [pagination, setPagination] = useState<PaginationState>(PREMIERE_PAGE);

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<MandateListItem | null>(null);

  // Default the selector to the most recent year with data, else the current mandate
  // year (computed server-side from the mandate changeover date).
  useEffect(() => {
    if (selectedYear !== null) return;
    const data = mandateYearsQuery.data;
    if (!data) return;
    setSelectedYear(data.items[0] ?? data.current ?? getCurrentMandateYear());
  }, [mandateYearsQuery.data, selectedYear]);

  const mandatesQuery = useMandatesByYear(selectedYear);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["current-officers"] });
    queryClient.invalidateQueries({ queryKey: ["mandate-years"] });
    queryClient.invalidateQueries({ queryKey: ["mandates"] });
    queryClient.invalidateQueries({ queryKey: ["members"] });
  };

  const createMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.createMandate({
        member_id: values.member_id,
        position_id: values.position_id,
        mandate_year: values.mandate_year,
      }),
    onSuccess: (_data, values) => {
      setShowCreate(false);
      setSelectedYear(values.mandate_year);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.updateMandate(editing!.id, {
        position_id: values.position_id,
        mandate_year: values.mandate_year,
      }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => mandateApi.deleteMandate(id),
    onSuccess: invalidate,
  });
  // Méthodes stables d'une mutation (l'objet renvoyé, lui, change à chaque rendu).
  const { mutateAsync: removeMandate, reset: resetRemove } = deleteMutation;

  // One year's mandates arrive in a single response: the table filters, sorts and pages them
  // client-side. Sorting compares the *displayed* values (the holder's label, the pole's human
  // label), in French alphabetical order.
  const colonnes = useMemo(() => {
    // Une colonne sans titre : les corbeilles se lisent seules.
    const actions = dataTableActionsColumn<MandateListItem>({
      actions: (m) => (
        <DeleteButton
          libelle="ce mandat"
          confirmation={{
            titre: "Supprimer le mandat",
            description: `Supprimer le mandat « ${m.position} » de ${personDisplayName(m)} pour ${m.mandate_year} ?`,
          }}
          onOuvertChange={(ouvert) => {
            if (!ouvert) resetRemove();
          }}
          onSupprimer={() => removeMandate(m.id)}
        />
      ),
    });
    return aide.columns([
      aide.accessor((m) => personDisplayName(m), {
        id: "name",
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Nom" />,
        meta: { libelle: "Nom" },
        sortFn: "texteFr",
        // Un vrai lien : le clic de ligne (modifier) n'est qu'un raccourci à la souris.
        cell: ({ row }) => (
          <DataTableCellLink href={`/members/${row.original.member_id}`}>
            {personDisplayName(row.original)}
          </DataTableCellLink>
        ),
      }),
      aide.accessor("position", {
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Poste" />,
        meta: { libelle: "Poste" },
        sortFn: "texteFr",
        // Le filtre par groupe porte sur le poste : un mandat hérite des groupes de son poste.
        filterFn: (row, _id, groupe: string) =>
          (groupCodesByPositionId.get(row.original.position_id) ?? []).includes(groupe),
        cell: ({ row }) => (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {row.original.position}
            {row.original.is_board ? <BoardBadge isBoard /> : null}
          </span>
        ),
      }),
      aide.accessor((m) => poleNameByCode.get(m.pole) ?? m.pole, {
        id: "pole",
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Pôle" />,
        meta: { libelle: "Pôle" },
        sortFn: "texteFr",
      }),
      ...(canManage ? [actions] : []),
    ]);
  }, [canManage, poleNameByCode, groupCodesByPositionId, removeMandate, resetRemove]);

  const filtres = useMemo(() => (group ? [{ id: "position", value: group }] : []), [group]);

  const table = useDataTable({
    donnees: mandatesQuery.data?.items ?? AUCUN,
    colonnes,
    idLigne: (m) => m.id,
    paginationClient: true,
    pagination,
    onPaginationChange: setPagination,
    filtresColonnes: filtres,
    tri,
    onTriChange: (maj) => {
      const suivant = typeof maj === "function" ? maj(tri) : maj;
      // Pas de « sans tri » : l'ordre par défaut (nom croissant) reprend.
      setTri(suivant.length > 0 ? suivant : DEFAULT_SORT);
    },
  });

  const officers = officersQuery.data;
  const years = mandateYearsQuery.data?.items ?? [];

  // L'année dans le titre du bureau ; tant qu'elle n'est pas connue, une barre lui garde sa
  // longueur.
  const anneeBureau = officers?.mandate_year ? (
    ` — ${officers.mandate_year}`
  ) : officersQuery.isLoading ? (
    <>
      {" — "}
      <SkeletonInline className="h-4 w-20" />
    </>
  ) : null;

  // La requête des mandats attend une année, choisie à l'arrivée des années : désactivée
  // jusque-là (ni en cours ni chargée), elle est en chargement pour la page. Sans années (leur
  // requête a échoué), aucune ne viendra : rien à lister.
  const sansAnnee = selectedYear === null && mandateYearsQuery.isError;
  const chargementMandats = mandatesQuery.isLoading || (selectedYear === null && !sansAnnee);
  // Le compteur dirait « 0 mandat » pendant le chargement : une barre à sa place.
  const { compteur, barre: barreCompteur } = compteurOuBarre(
    chargementMandats,
    mandatesQuery.data ? { table, unite: UNITE } : undefined,
  );

  return (
    <PageContainer>
      <PageHeader
        titre="Mandat"
        description="Postes occupés par les membres, année par année."
        actions={
          <>
            {canHandover ? (
              <Button variant="outline" onClick={() => setShowHandoverIntro(true)}>
                Utilitaire de passation
              </Button>
            ) : null}
            <PermissionGate permission="eticmembers.org.manage">
              <Button onClick={() => setShowCreate(true)}>
                <PlusIcon data-icon="inline-start" />
                Ajouter un mandat
              </Button>
            </PermissionGate>
          </>
        }
      />

      <SectionCard titre={<>Bureau actuel{anneeBureau}</>}>
        <QueryBoundary requete={officersQuery} squelette={<OfficersSkeleton />}>
          {(data) => (
            <ul className={GRILLE_BUREAU}>
              {POSTES_BUREAU.map((poste) => (
                <OfficerItem
                  key={poste}
                  titre={MANDATE_TYPE_LABELS[poste]}
                  officer={data[poste] ?? null}
                />
              ))}
            </ul>
          )}
        </QueryBoundary>
      </SectionCard>

      <SectionCard
        titre="Mandats"
        actions={
          <div className="flex items-center gap-2">
            {/* Masqué sur téléphone, où il serrait le titre (le sélecteur garde son nom par
                `aria-label`). */}
            <span className="hidden text-sm text-muted-foreground sm:inline">Année de mandat</span>
            <Select
              value={selectedYear ?? ""}
              onValueChange={(year) => {
                if (!year) return;
                setSelectedYear(year);
                setPagination((p) => ({ ...p, pageIndex: 0 }));
              }}
              disabled={years.length === 0}
            >
              <SelectTrigger aria-label="Année de mandat" className="w-36">
                {/* « Aucune année » seulement une fois les années connues : pendant leur
                    chargement, le sélecteur reste vide (et désactivé). */}
                <SelectValue
                  placeholder={
                    mandateYearsQuery.data && years.length === 0 ? "Aucune année" : undefined
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {years.map((y) => (
                  <SelectItem key={y} value={y}>
                    {y}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          <QueryErrorBanner requete={mandateYearsQuery} />
          {/* Montés dès le chargement, et à la même place après : le tableau (en-têtes et cadre
              réels) montre des lignes fantômes et annonce lui-même « Chargement… ». */}
          {sansAnnee ? null : (
            <>
              <DataTableToolbar
                filtres={
                  <DataTableSelectFilter
                    libelle="Filtrer par groupe"
                    libelleTous="Tous les groupes"
                    valeur={group || null}
                    onValeurChange={(valeur) => setGroup(valeur ?? "")}
                    options={(groupsQuery.data?.items ?? []).map((g) => ({
                      valeur: g.code,
                      libelle: g.name,
                    }))}
                  />
                }
                filtresActifs={group ? 1 : 0}
                onReinitialiser={() => setGroup("")}
                compteur={compteur}
              >
                {barreCompteur}
              </DataTableToolbar>
              <DataTable
                table={table}
                libelle="Mandats"
                requete={mandatesQuery}
                enChargement={chargementMandats}
                lignesChargement={LIGNES_CHARGEMENT}
                vide={
                  group
                    ? "Aucun mandat n'accorde ce groupe pour cette année de mandat."
                    : "Aucun mandat pour cette année de mandat."
                }
                unite={UNITE}
                onActiverLigne={canManage ? (m) => setEditing(m) : undefined}
              />
              {mandatesQuery.data ? <DataTablePagination table={table} /> : null}
            </>
          )}
        </div>
      </SectionCard>

      {showCreate ? (
        <MandateFormModal
          mode="create"
          initial={selectedYear ? { mandate_year: selectedYear } : undefined}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutateAsync(values)}
        />
      ) : null}

      {editing ? (
        <MandateFormModal
          mode="edit"
          lockedMemberId={editing.member_id}
          lockedMemberLabel={`${personDisplayName(editing)} (${editing.email})`}
          initial={{
            member_id: editing.member_id,
            position_id: editing.position_id,
            mandate_year: editing.mandate_year,
          }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutateAsync(values)}
        />
      ) : null}

      <HandoverIntroDialog
        currentYear={mandateYearsQuery.data?.current ?? getCurrentMandateYear()}
        ouvert={showHandoverIntro}
        onOuvertChange={setShowHandoverIntro}
        onConfirm={() => navigate("/mandate/handover")}
      />
    </PageContainer>
  );
}
