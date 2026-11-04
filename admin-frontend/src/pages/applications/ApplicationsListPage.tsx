import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  DataTable,
  DataTableCellLink,
  DataTableColumnHeader,
  ExplainedBadge,
  PageContainer,
  PageHeader,
  StatusBadge,
  createDataTableColumnHelper,
  formaterDateHeure,
  useDataTable,
} from "@etic-insa/ui";
import type { DataTableUnite } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { useApplications } from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { BoolBadge } from "../../components/MemberBadges";
import { RequirePermission } from "../../components/RequirePermission";
import { ApplicationFormModal } from "./ApplicationFormModal";
import { ApplicationSecretDialog } from "./ApplicationSecretDialog";
import { previousSecretDeadline } from "./previousSecret";
import type { Application, ApplicationCreatedResponse } from "../../types/api";

export function ApplicationsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <ApplicationsListPageContent />
    </RequirePermission>
  );
}

const UNITE: DataTableUnite = { singulier: "application", pluriel: "applications" };
const AUCUNE: Application[] = [];
const aide = createDataTableColumnHelper<Application>();

/** Ordre de tri du SSO : activé, incomplet, désactivé. */
function ssoState(a: Application): "enabled" | "incomplete" | "disabled" {
  if (!a.sso_enabled) return "disabled";
  return a.redirect_uris.length === 0 ? "incomplete" : "enabled";
}

// Liste chargée en entier : tri côté client.
const COLONNES = aide.columns([
  aide.accessor("name", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Nom" />,
    meta: { libelle: "Nom" },
    // Un vrai lien : le clic de ligne n'est qu'un raccourci à la souris.
    cell: ({ row }) => (
      <DataTableCellLink href={`/applications/${row.original.id}`}>
        {row.original.name}
      </DataTableCellLink>
    ),
  }),
  aide.accessor("code", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="Code" />,
    meta: { libelle: "Code" },
    cell: ({ getValue }) => <span className="font-mono text-xs">{getValue()}</span>,
  }),
  aide.accessor((a) => a.base_url ?? "", {
    id: "base_url",
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="URL" />,
    meta: { libelle: "URL" },
    cell: ({ row }) =>
      row.original.base_url ? (
        <span className="block max-w-64 truncate text-muted-foreground">
          {row.original.base_url}
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      ),
  }),
  aide.accessor(ssoState, {
    id: "sso",
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="SSO" />,
    meta: { libelle: "SSO" },
    cell: ({ row }) => {
      const state = ssoState(row.original);
      // Off is not an error: neutral, not red.
      if (state === "incomplete") {
        return (
          <ExplainedBadge explication="Aucune URL de retour : toute connexion SSO est refusée">
            <StatusBadge ton="warning">Incomplet</StatusBadge>
          </ExplainedBadge>
        );
      }
      return state === "enabled" ? (
        <StatusBadge ton="success">Activé</StatusBadge>
      ) : (
        <StatusBadge>Désactivé</StatusBadge>
      );
    },
  }),
  aide.accessor("is_active", {
    header: ({ column }) => <DataTableColumnHeader column={column} libelle="État" />,
    meta: { libelle: "État" },
    cell: ({ row }) => {
      const a = row.original;
      const previousDeadline = previousSecretDeadline(a);
      return (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <BoolBadge value={a.is_active} trueLabel="Active" falseLabel="Révoquée" />
          {previousDeadline ? (
            <ExplainedBadge
              explication={`Ancien secret accepté jusqu'au ${formaterDateHeure(previousDeadline)} : l'invalider depuis la fiche`}
            >
              <StatusBadge ton="warning">Ancien secret</StatusBadge>
            </ExplainedBadge>
          ) : null}
        </span>
      );
    },
  }),
]);

function ApplicationsListPageContent() {
  const applicationsQuery = useApplications();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [showCreate, setShowCreate] = useState(false);
  // Le secret en clair vit ici le temps que l'utilisateur le copie — et dans `data` de la
  // mutation qui l'a obtenu, d'où le `reset()` à la fermeture (voir `closeRevealed`). Il n'est
  // jamais remis dans le cache de la liste, que `invalidate()` referait tourner.
  const [revealed, setRevealed] = useState<ApplicationCreatedResponse | null>(null);

  const table = useDataTable({
    donnees: applicationsQuery.data?.items ?? AUCUNE,
    colonnes: COLONNES,
    idLigne: (a) => a.id,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["applications"] });

  const createMutation = useMutation({
    mutationFn: applicationsApi.create,
    onSuccess: (application) => {
      setShowCreate(false);
      // Seule occasion où le serveur livre le secret en clair : l'afficher immédiatement,
      // sans quoi il est perdu et l'application doit repasser par une régénération.
      setRevealed(application);
      invalidate();
    },
  });

  // Fermer le dialogue du secret, c'est aussi l'oublier : la mutation de création garde sa
  // réponse (`data`, secret compris) tant qu'on ne la remet pas à zéro.
  function closeRevealed() {
    const created = revealed?.id;
    setRevealed(null);
    createMutation.reset();
    // A new application is not usable yet: carry on with its SSO and scopes, on its page.
    if (created) navigate(`/applications/${created}`);
  }

  return (
    <PageContainer>
      <PageHeader
        titre="Applications satellites"
        description="Outils de l'association qui s'appuient sur ETIC Members pour la connexion et les droits."
        actions={
          <Button onClick={() => setShowCreate(true)}>
            <PlusIcon data-icon="inline-start" />
            Déclarer une application
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        {/* Every action on an existing application (SSO, scopes, secret, revocation,
            deletion) lives on its page: the list only opens it and declares new ones. */}
        <DataTable
          table={table}
          libelle="Applications satellites"
          requete={applicationsQuery}
          enChargement={applicationsQuery.isPending}
          // Les outils satellites de l'association se comptent sur les doigts d'une main (ETIC
          // Docs, n8n…) : trois lignes fantômes, la taille habituelle de la liste.
          lignesChargement={3}
          vide="Aucune application déclarée."
          unite={UNITE}
          feminin
          onActiverLigne={(a) => navigate(`/applications/${a.id}`)}
        />
      </div>

      {showCreate ? (
        <ApplicationFormModal
          mode="create"
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          // Declared without SSO: it is enabled afterwards, from the application's page.
          onSubmit={(values) => createMutation.mutateAsync({ ...values, sso_enabled: false })}
        />
      ) : null}

      {revealed ? (
        <ApplicationSecretDialog application={revealed} mode="created" onClose={closeRevealed} />
      ) : null}
    </PageContainer>
  );
}
