import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  DataTable,
  DataTableCellLink,
  DataTableColumnHeader,
  DeleteButton,
  EmptyState,
  SectionCard,
  createDataTableColumnHelper,
  dataTableActionsColumn,
  useDataTable,
  EmptyValue,
} from "@etic-insa/ui";
import type { DataTableUnite } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { usePoles } from "../../hooks/usePoles";
import { usePositions } from "../../hooks/usePositions";
import { polesApi } from "../../api/poles";
import { PermissionGate } from "../../components/PermissionGate";
import { useAuth } from "../../auth/AuthContext";
import { toSnakeCode } from "../../utils/slug";
import type { Pole } from "../../types/api";
import { PoleFormModal } from "./PoleFormModal";
import type { PoleFormValues } from "./PoleFormModal";

const AUCUN: Pole[] = [];
const UNITE: DataTableUnite = { singulier: "pôle", pluriel: "pôles" };
/** Lignes fantômes : l'association compte une demi-douzaine de pôles. */
const LIGNES_CHARGEMENT = 6;
const aide = createDataTableColumnHelper<Pole>();

/** Bouton d'ajout, dans l'en-tête de la carte. */
function AddPoleButton({ onClick }: { onClick: () => void }) {
  return (
    <PermissionGate permission="eticmembers.org.manage">
      <Button onClick={onClick}>
        <PlusIcon data-icon="inline-start" />
        Ajouter un pôle
      </Button>
    </PermissionGate>
  );
}

export function PolesSection() {
  const polesQuery = usePoles();
  const positionsQuery = usePositions();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.org.manage");

  // Positions per pole: shown in the table, and a pole still holding positions cannot be
  // deleted (the API answers 409), so its delete button is locked up front.
  const positionCountByPole = useMemo(() => {
    if (!positionsQuery.data) return null;
    const counts = new Map<string, number>();
    for (const p of positionsQuery.data.items) {
      counts.set(p.pole, (counts.get(p.pole) ?? 0) + 1);
    }
    return counts;
  }, [positionsQuery.data]);

  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Pole | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["poles"] });

  const createMutation = useMutation({
    mutationFn: (values: PoleFormValues) =>
      polesApi.create({ code: toSnakeCode(values.name), name: values.name }),
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: PoleFormValues) => polesApi.update(editing!.code, { name: values.name }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (code: string) => polesApi.remove(code),
    onSuccess: invalidate,
  });
  // Méthodes stables d'une mutation (l'objet renvoyé, lui, change à chaque rendu).
  const { mutateAsync: removePole, reset: resetRemove } = deleteMutation;

  // Liste chargée en entier : tri côté client.
  const colonnes = useMemo(() => {
    const countOf = (p: Pole) => positionCountByPole?.get(p.code) ?? 0;
    const actions = dataTableActionsColumn<Pole>({
      actions: (p) => (
        <DeleteButton
          libelle="ce pôle"
          verrou={
            // Postes pas encore chargés : on ne sait pas, donc pas de suppression.
            !positionCountByPole
              ? "Vérification des postes du pôle en cours"
              : countOf(p) > 0
                ? "Pôle utilisé par des postes : déplacez ou supprimez-les d'abord"
                : undefined
          }
          confirmation={{
            titre: "Supprimer le pôle",
            description: `Supprimer le pôle « ${p.name} » ?`,
          }}
          onOuvertChange={(ouvert) => {
            if (!ouvert) resetRemove();
          }}
          onSupprimer={() => removePole(p.code)}
        />
      ),
    });
    return aide.columns([
      aide.accessor("name", {
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Nom" />,
        meta: { libelle: "Nom" },
        sortFn: "texteFr",
        // Le clic de ligne n'est qu'un raccourci à la souris : le nom ouvre aussi la
        // modification au clavier.
        cell: ({ row }) =>
          canManage ? (
            <DataTableCellLink aria-haspopup="dialog" onClick={() => setEditing(row.original)}>
              {row.original.name}
            </DataTableCellLink>
          ) : (
            row.original.name
          ),
      }),
      aide.accessor("code", {
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Code" />,
        meta: { libelle: "Code" },
        cell: ({ getValue }) => <span className="font-mono text-xs">{getValue()}</span>,
      }),
      // Indéfini (« — ») tant que les postes ne sont pas chargés.
      aide.accessor((p) => (positionCountByPole ? countOf(p) : undefined), {
        id: "positions",
        header: ({ column }) => <DataTableColumnHeader column={column} libelle="Postes" />,
        meta: { libelle: "Postes", className: "text-right tabular-nums" },
        cell: ({ getValue }) => getValue() ?? <EmptyValue />,
      }),
      ...(canManage ? [actions] : []),
    ]);
  },[canManage, positionCountByPole, removePole, resetRemove]);

  const table = useDataTable({
    donnees: polesQuery.data?.items ?? AUCUN,
    colonnes,
    idLigne: (p) => p.id,
    etatInitial: { tri: [{ id: "name", desc: false }] },
  });

  return (
    <SectionCard titre="Pôles" actions={<AddPoleButton onClick={() => setShowCreate(true)} />}>
      <div className="flex flex-col gap-4">
        {polesQuery.data?.items.length === 0 ? (
          // Sans bouton : celui de l'en-tête de la carte est juste au-dessus.
          <EmptyState titre="Aucun pôle défini." />
        ) : (
          // Monté dès le chargement : ses vrais en-têtes et son cadre entourent des lignes
          // fantômes, et il annonce lui-même « Chargement… ».
          <DataTable
            table={table}
            libelle="Pôles"
            requete={polesQuery}
            enChargement={polesQuery.isLoading}
            lignesChargement={LIGNES_CHARGEMENT}
            unite={UNITE}
            onActiverLigne={canManage ? (p) => setEditing(p) : undefined}
          />
        )}
      </div>

      {showCreate ? (
        <PoleFormModal
          mode="create"
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutateAsync(values)}
        />
      ) : null}

      {editing ? (
        <PoleFormModal
          mode="edit"
          initial={{ name: editing.name }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutateAsync(values)}
        />
      ) : null}
    </SectionCard>
  );
}
