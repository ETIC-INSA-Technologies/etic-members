import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog, ErrorBanner, Loading } from "@etic-insa/ui";
import { applicationsApi } from "../../api/applications";
import { useApplicationPermissions } from "../../hooks/useApplications";
import type { Application } from "../../types/api";

interface ApplicationDeleteDialogProps {
  application: Application;
  onDeleted: () => void;
  onCancel: () => void;
}

/**
 * Definitive deletion of an application, shared by the list and the application's page.
 *
 * The server takes everything with it but the audit log: scopes, SSO codes and sessions, and
 * the permissions under the application's prefix, pulled out of every group granting them.
 * The dialog reads those permissions first and names them, so nobody deletes rights granted
 * to members without seeing which; confirming stays locked (`verrou`) until they are known.
 */
export function ApplicationDeleteDialog({
  application,
  onDeleted,
  onCancel,
}: ApplicationDeleteDialogProps) {
  const queryClient = useQueryClient();
  const permissionsQuery = useApplicationPermissions(application.id);

  const deleteMutation = useMutation({
    mutationFn: () => applicationsApi.remove(application.id),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ["application-permissions", application.id] });
      queryClient.removeQueries({ queryKey: ["applications", application.id] });
      queryClient.invalidateQueries({ queryKey: ["applications"] });
      onDeleted();
    },
  });

  const scopes = permissionsQuery.data?.items ?? [];
  const own = permissionsQuery.data?.own ?? [];

  return (
    <ConfirmDialog
      // Monté ouvert, démonté par la page : seul un renoncement la prévient (un succès navigue).
      ouvert
      onAnnuler={onCancel}
      titre="Supprimer l'application"
      description={`Supprimer définitivement « ${application.name} » ? Cette action est irréversible.`}
      libelleConfirmer="Supprimer définitivement"
      verrou={
        permissionsQuery.isSuccess
          ? undefined
          : permissionsQuery.isError
            ? "Les permissions emportées n'ont pas pu être lues"
            : "Lecture des permissions emportées…"
      }
      onConfirmer={() => deleteMutation.mutateAsync()}
    >
      {permissionsQuery.isError ? (
        <ErrorBanner erreur={permissionsQuery.error} />
      ) : permissionsQuery.isLoading ? (
        <Loading />
      ) : (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          <li>
            Son secret cesse aussitôt de fonctionner et les sessions SSO de ses membres prennent
            fin.
          </li>
          {scopes.length > 0 ? (
            <li>
              {scopes.length > 1
                ? `Ses ${scopes.length} droits rattachés lui sont retirés.`
                : "Son droit rattaché lui est retiré."}
            </li>
          ) : null}
          {own.length > 0 ? (
            <li>
              {own.length > 1
                ? `Les ${own.length} permissions du préfixe `
                : "La permission du préfixe "}
              <span className="font-mono text-xs">{application.code}.</span>{" "}
              {own.length > 1
                ? "sont supprimées et retirées des groupes qui les accordent : "
                : "est supprimée et retirée des groupes qui l'accordent : "}
              <span className="font-mono text-xs break-all">
                {own.map((p) => p.code).join(", ")}
              </span>
              .
            </li>
          ) : null}
          <li>Seul le journal d'audit en garde la trace.</li>
        </ul>
      )}
      <p className="text-sm text-muted-foreground">
        Pour couper son accès sans rien perdre, révoquez-la plutôt : la révocation est réversible.
      </p>
    </ConfirmDialog>
  );
}
