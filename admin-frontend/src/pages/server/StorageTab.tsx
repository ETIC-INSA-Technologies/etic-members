import { useCallback, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  ButtonLink,
  ConfirmDialog,
  DataTable,
  DataTableBulkActions,
  DataTableCellLink,
  DataTableColumnHeader,
  DataTablePagination,
  DataTableSelectFilter,
  DataTableToolbar,
  DeleteButton,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  EmptyValue,
  ExplainedBadge,
  Loading,
  QueryErrorBanner,
  StatGrid,
  StatTile,
  StatusBadge,
  createDataTableColumnHelper,
  dataTableActionsColumn,
  dataTableSelectionColumn,
  compte,
  formaterAnciennete,
  formaterDateHeure,
  formaterOctets,
  useAuthObjectUrlEtat,
  useDataTable,
} from "@etic-insa/ui";
import type {
  AuthImageCharger,
  DataTableUnite,
  RowSelectionState,
  SortingState,
} from "@etic-insa/ui";
import { DownloadIcon, TrashIcon } from "lucide-react";
import { useStorage } from "../../hooks/useSystem";
import { systemApi } from "../../api/system";
import { useAuth } from "../../auth/AuthContext";
import { MONO } from "../../utils/classes";
import { SkeletonInline, compteurOuBarre } from "../../components/Skeletons";
import { SkeletonStatIndication, SkeletonStatValue } from "./ServerSkeletons";
import type { StoredFile, StoredFileKind, StoredFileStatus } from "../../types/api";

const KIND_LABELS: Record<StoredFileKind, string> = {
  photo: "Photo de profil",
  membership_form: "Bulletin d'adhésion",
};

const CONTENT_TYPE_LABELS: Record<string, string> = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WEBP",
  "application/pdf": "PDF",
};

const KIND_OPTIONS = [
  { valeur: "photo", libelle: "Photos de profil" },
  { valeur: "membership_form", libelle: "Bulletins d'adhésion" },
];

const STATUS_OPTIONS = [
  { valeur: "referenced", libelle: "Référencés" },
  { valeur: "orphan", libelle: "Orphelins" },
  { valeur: "temp", libelle: "Temporaires" },
];

const DEFAULT_SORT: SortingState = [{ id: "modified", desc: true }];

function FileStatusBadge({ status }: { status: StoredFileStatus }) {
  if (status === "referenced") return <StatusBadge ton="success">Référencé</StatusBadge>;
  if (status === "orphan") return <StatusBadge ton="warning">Orphelin</StatusBadge>;
  return <StatusBadge>Temporaire</StatusBadge>;
}

/** A file can be previewed when we can locate it on disk (member id) and it is an
 * image or a PDF. In-progress temp writes have no stable id and are skipped. */
function isPreviewable(f: StoredFile): boolean {
  if (!f.member_id || f.status === "temp") return false;
  const ct = f.content_type ?? "";
  return ct.startsWith("image/") || ct === "application/pdf";
}

/** Identifiant d'une ligne : le type et le membre, ou le nom d'un fichier sans membre. */
function rowId(f: StoredFile): string {
  return `${f.kind}/${f.member_id ?? f.filename}`;
}

const UNITE: DataTableUnite = { singulier: "fichier", pluriel: "fichiers" };
const AUCUN: StoredFile[] = [];
/** Lignes fantômes : un inventaire peuplé remplit d'ordinaire plus d'une page ; dix lignes en
 *  donnent la forme sans réserver la hauteur d'une page entière. */
const LIGNES_CHARGEMENT = 10;
const aide = createDataTableColumnHelper<StoredFile>();

function deleteMessage(f: StoredFile): string {
  return f.status === "referenced"
    ? `Supprimer définitivement ${KIND_LABELS[f.kind].toLowerCase()} de ${
        f.member_label ?? "ce membre"
      } ? La référence du membre sera également retirée. Cette action est irréversible.`
    : `Supprimer définitivement ce fichier (${f.filename}) ? Cette action est irréversible.`;
}

function StoragePreviewDialog({ file, onClose }: { file: StoredFile; onClose: () => void }) {
  // Les octets par l'appel authentifié de l'API ; `rowId` identifie le fichier pour le hook.
  // Seul un fichier rattaché à un membre est prévisualisable (`isPreviewable`).
  const charger: AuthImageCharger = (_id, signal) =>
    systemApi.readStorageFile(file.kind, file.member_id as string, signal);
  // L'échec se distingue du chargement : l'aperçu dit alors « indisponible ».
  const { url: objectUrl, echec: failed } = useAuthObjectUrlEtat(rowId(file), charger);

  const isPdf = file.content_type === "application/pdf";
  const title = `${KIND_LABELS[file.kind]} — ${file.member_label ?? file.filename}`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-48 items-center justify-center">
          {failed ? (
            <EmptyState titre="Aperçu indisponible pour ce fichier." />
          ) : !objectUrl ? (
            <Loading />
          ) : isPdf ? (
            <iframe title={title} src={objectUrl} className="h-[70vh] w-full rounded-md border" />
          ) : (
            <img src={objectUrl} alt={title} className="max-h-[70vh] rounded-md object-contain" />
          )}
        </div>
        {objectUrl ? (
          <DialogFooter>
            {/* `lien="a"` : une adresse `blob:` à télécharger, pas une page du routeur. */}
            <ButtonLink lien="a" variant="outline" href={objectUrl} download={file.filename}>
              <DownloadIcon data-icon="inline-start" />
              Télécharger
            </ButtonLink>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function StorageTab() {
  const storageQuery = useStorage();
  const [kind, setKind] = useState<"" | StoredFileKind>("");
  const [status, setStatus] = useState<"" | StoredFileStatus>("");
  const [tri, setTri] = useState<SortingState>(DEFAULT_SORT);
  const [preview, setPreview] = useState<StoredFile | null>(null);
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [confirmBulk, setConfirmBulk] = useState(false);

  const { hasPermission } = useAuth();
  const canManageMembers = hasPermission("eticmembers.members.manage");
  const queryClient = useQueryClient();
  const deleteMutation = useMutation({
    mutationFn: (f: StoredFile) => systemApi.deleteStorageFile(f.kind, f.member_id as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["system-storage"] });
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: (selected: StoredFile[]) =>
      systemApi.bulkDeleteStorageFiles(
        selected.map((f) => ({ kind: f.kind, member_id: f.member_id as string })),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["system-storage"] });
      setSelection({});
      setConfirmBulk(false);
    },
  });

  // Deletable via the storage endpoint, keyed by member id: temp files have no stable id
  // and are cleaned automatically. system.manage (already required to see the page) lets
  // one delete orphan files; deleting a file a member still references also edits that
  // member, so it additionally needs members.manage (the server enforces it). Mirrors the
  // backend rule so we don't show a button that would 403.
  const deleteBlocker = useCallback(
    (f: StoredFile): string | undefined => {
      if (f.status === "temp") return "Fichier temporaire : il est nettoyé automatiquement.";
      if (!f.member_id) return "Fichier sans membre : il ne peut pas être supprimé d'ici.";
      if (f.status === "referenced" && !canManageMembers) {
        return "Supprimer un fichier encore référencé par un membre requiert la gestion des membres.";
      }
      return undefined;
    },
    [canManageMembers],
  );
  const canDelete = useCallback((f: StoredFile) => deleteBlocker(f) === undefined, [deleteBlocker]);

  const deleteFile = deleteMutation.mutateAsync;

  const colonnes = useMemo(
    () =>
      aide.columns([
        dataTableSelectionColumn<StoredFile>({
          libelleLigne: (f) => `Sélectionner ${f.filename}`,
          libelleTout: "Sélectionner tous les fichiers supprimables de la page",
          verrouLigne: deleteBlocker,
        }),
        aide.accessor((f) => KIND_LABELS[f.kind], {
          id: "kind",
          header: ({ column }) => <DataTableColumnHeader column={column} libelle="Type" />,
          meta: { libelle: "Type" },
          sortFn: "texteFr",
          filterFn: "equals",
          cell: ({ row }) => (
            <Badge variant={row.original.kind === "photo" ? "secondary" : "default"}>
              {KIND_LABELS[row.original.kind]}
            </Badge>
          ),
        }),
        aide.accessor((f) => f.member_label ?? "", {
          id: "member",
          header: ({ column }) => <DataTableColumnHeader column={column} libelle="Membre" />,
          meta: { libelle: "Membre" },
          sortFn: "texteFr",
          cell: ({ row }) => {
            const f = row.original;
            return f.member_label && f.member_id ? (
              <DataTableCellLink href={`/members/${f.member_id}`}>{f.member_label}</DataTableCellLink>
            ) : (
              f.status === "temp" ? (
                <EmptyValue />
              ) : (
                <span className="text-muted-foreground">Membre supprimé</span>
              )
            );
          },
        }),
        aide.accessor("filename", {
          header: ({ column }) => <DataTableColumnHeader column={column} libelle="Fichier" />,
          meta: { libelle: "Fichier" },
          sortFn: "texteFr",
          // Le nom ouvre l'aperçu : le clic de ligne n'est qu'un raccourci à la souris.
          cell: ({ row }) =>
            isPreviewable(row.original) ? (
              <DataTableCellLink className={MONO} onClick={() => setPreview(row.original)}>
                {row.original.filename}
              </DataTableCellLink>
            ) : (
              <span className={MONO}>{row.original.filename}</span>
            ),
        }),
        aide.accessor("content_type", {
          header: "Format",
          enableSorting: false,
          cell: ({ row }) => {
            const ct = row.original.content_type;
            return ct ? (CONTENT_TYPE_LABELS[ct] ?? ct) : <EmptyValue />;
          },
        }),
        aide.accessor("size_bytes", {
          id: "size",
          header: ({ column }) => <DataTableColumnHeader column={column} libelle="Taille" />,
          meta: { libelle: "Taille", className: "tabular-nums" },
          cell: ({ row }) => formaterOctets(row.original.size_bytes),
        }),
        aide.accessor("modified_at", {
          id: "modified",
          header: ({ column }) => <DataTableColumnHeader column={column} libelle="Modifié" />,
          meta: { libelle: "Modifié" },
          // L'âge se lit d'un coup d'œil ; la date exacte, au survol ou au focus.
          cell: ({ row }) => {
            const exacte = formaterDateHeure(row.original.modified_at);
            return (
              <ExplainedBadge
                explication={exacte}
                texteLu={` (${exacte})`}
                render={<time dateTime={row.original.modified_at} />}
                className="rounded-sm"
              >
                {formaterAnciennete(row.original.modified_at)}
              </ExplainedBadge>
            );
          },
        }),
        aide.accessor("status", {
          header: "Statut",
          enableSorting: false,
          filterFn: "equals",
          cell: ({ row }) => <FileStatusBadge status={row.original.status} />,
        }),
        dataTableActionsColumn<StoredFile>({
          actions: (f) =>
            deleteBlocker(f) === undefined ? (
              <DeleteButton
                libelle="ce fichier"
                onSupprimer={() => deleteFile(f)}
                confirmation={{
                  titre: "Supprimer le fichier",
                  description: deleteMessage(f),
                  libelleConfirmer: "Supprimer",
                }}
              />
            ) : null,
        }),
      ]),
    [deleteBlocker, deleteFile],
  );

  const data = storageQuery.data;

  // The endpoint returns the whole inventory at once (bounded by the member count): the
  // table filters, sorts and pages it client-side, and goes back to page 1 on a new filter.
  const filtres = useMemo(
    () => [
      ...(kind ? [{ id: "kind", value: KIND_LABELS[kind] }] : []),
      ...(status ? [{ id: "status", value: status }] : []),
    ],
    [kind, status],
  );

  const table = useDataTable({
    donnees: data?.files ?? AUCUN,
    colonnes,
    idLigne: rowId,
    paginationClient: true,
    filtresColonnes: filtres,
    tri,
    onTriChange: (maj) => {
      const suivant = typeof maj === "function" ? maj(tri) : maj;
      // Pas de « sans tri » : l'ordre par défaut reprend.
      setTri(suivant.length > 0 ? suivant : DEFAULT_SORT);
    },
    selection,
    onSelectionChange: setSelection,
    ligneSelectionnable: canDelete,
  });

  // La sélection ne garde que des lignes affichées (changer de page ou de filtre la réduit).
  const selectedFiles = (data?.files ?? AUCUN).filter(
    (f) => selection[rowId(f)] && canDelete(f),
  );

  // Sans répertoire de stockage, l'état vide remplace le tout ; une erreur sans données, le
  // bandeau seul.
  if (data && !data.available) {
    return (
      <div className="flex flex-col gap-4">
        <QueryErrorBanner requete={storageQuery} />
        <EmptyState
          titre="Aucun média stocké sur ce serveur"
          description={
            <>
              Répertoire de stockage introuvable : <span className={MONO}>{data.directory}</span>
            </>
          }
        />
      </div>
    );
  }
  const chargement = storageQuery.isLoading;
  if (!data && !chargement) return <QueryErrorBanner requete={storageQuery} />;

  // Pendant le chargement, l'onglet garde sa forme peuplée (la plus courante) : les vraies
  // tuiles, valeurs en barres, la vraie barre d'outils et le vrai tableau, en lignes
  // fantômes — c'est lui qui annonce « Chargement… », et tout reste monté à l'arrivée des
  // données.
  const { compteur, barre: barreCompteur } = compteurOuBarre(
    chargement,
    data ? { table, unite: UNITE } : undefined,
  );

  return (
    <div className="flex flex-col gap-4">
      <StatGrid aria-hidden={chargement || undefined}>
        <StatTile
          libelle="Fichiers stockés"
          valeur={data ? data.total_count : <SkeletonStatValue />}
          indication={
            data ? `${formaterOctets(data.total_size_bytes)} au total` : <SkeletonStatIndication />
          }
        />
        <StatTile
          libelle="Photos de profil"
          valeur={data ? data.photos.count : <SkeletonStatValue />}
          indication={data ? formaterOctets(data.photos.size_bytes) : <SkeletonStatIndication />}
        />
        <StatTile
          libelle="Bulletins d'adhésion"
          valeur={data ? data.membership_forms.count : <SkeletonStatValue />}
          indication={
            data ? formaterOctets(data.membership_forms.size_bytes) : <SkeletonStatIndication />
          }
        />
        <StatTile
          libelle="Espace disque libre"
          valeur={data ? formaterOctets(data.disk.free_bytes) : <SkeletonStatValue />}
          indication={
            data ? `sur ${formaterOctets(data.disk.total_bytes)}` : <SkeletonStatIndication />
          }
        />
      </StatGrid>

      <DataTableToolbar
        filtres={
          <>
            <DataTableSelectFilter
              libelle="Filtrer par type"
              libelleTous="Tous les types"
              valeur={kind || null}
              onValeurChange={(valeur) => setKind((valeur ?? "") as "" | StoredFileKind)}
              options={KIND_OPTIONS}
            />
            <DataTableSelectFilter
              libelle="Filtrer par statut"
              libelleTous="Tous les statuts"
              valeur={status || null}
              onValeurChange={(valeur) => setStatus((valeur ?? "") as "" | StoredFileStatus)}
              options={STATUS_OPTIONS}
            />
          </>
        }
        filtresActifs={[kind, status].filter(Boolean).length}
        onReinitialiser={() => {
          setKind("");
          setStatus("");
        }}
        compteur={compteur}
      >
        {barreCompteur}
      </DataTableToolbar>

      <DataTable
        table={table}
        libelle="Fichiers stockés"
        requete={storageQuery}
        enChargement={chargement}
        lignesChargement={LIGNES_CHARGEMENT}
        vide="Aucun fichier pour ces critères."
        unite={UNITE}
        onActiverLigne={(f) => {
          if (isPreviewable(f)) setPreview(f);
        }}
      />

      <DataTablePagination table={table} />

      <p aria-hidden={chargement || undefined} className="text-sm text-muted-foreground">
        Répertoire{"\u00a0"}:{" "}
        {data ? (
          <span className={MONO}>{data.directory}</span>
        ) : (
          <SkeletonInline className="h-4 w-64 max-w-full" />
        )}
      </p>

      <DataTableBulkActions table={table} unite={UNITE}>
        {/* Keeps its label, unlike the per-row buttons: this one acts on a selection whose
            size the wording carries, and an unlabelled bin in a toolbar would not say what
            it deletes. */}
        <Button
          variant="destructive"
          size="sm"
          disabled={bulkDeleteMutation.isPending}
          onClick={() => setConfirmBulk(true)}
        >
          <TrashIcon data-icon="inline-start" />
          Supprimer la sélection
        </Button>
      </DataTableBulkActions>

      {preview ? <StoragePreviewDialog file={preview} onClose={() => setPreview(null)} /> : null}

      <ConfirmDialog
        ouvert={confirmBulk && selectedFiles.length > 0}
        onOuvertChange={(ouvert) => {
          setConfirmBulk(ouvert);
          if (!ouvert) bulkDeleteMutation.reset();
        }}
        titre="Supprimer les fichiers sélectionnés"
        description={
          `Supprimer définitivement ${compte(selectedFiles.length, "fichier")} ? Cette action est irréversible.` +
          (selectedFiles.some((f) => f.status === "referenced")
            ? " Les références des membres concernés seront également retirées."
            : "")
        }
        libelleConfirmer="Supprimer"
        onConfirmer={() => bulkDeleteMutation.mutateAsync(selectedFiles)}
      />
    </div>
  );
}
