import { useMutation, useQueryClient } from "@tanstack/react-query";
import { applicationsApi } from "../../api/applications";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { Modal } from "../../components/Modal";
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
 * to members without seeing which; confirming stays disabled until they are known.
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
  const busy = deleteMutation.isPending;

  return (
    <Modal
      title="Supprimer l'application"
      onClose={busy ? () => {} : onCancel}
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Annuler
          </Button>
          <Button
            variant="danger"
            disabled={busy || !permissionsQuery.isSuccess}
            onClick={() => deleteMutation.mutate()}
          >
            {busy ? "Suppression…" : "Supprimer définitivement"}
          </Button>
        </>
      }
    >
      {deleteMutation.error ? <ErrorBanner error={deleteMutation.error} /> : null}
      <p style={{ marginTop: 0 }}>
        Supprimer définitivement « {application.name} » ? Cette action est irréversible.
      </p>
      {permissionsQuery.isError ? (
        <ErrorBanner error={permissionsQuery.error} />
      ) : permissionsQuery.isLoading ? (
        <Loading />
      ) : (
        <ul className="delete-consequences">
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
              <span className="mono">{application.code}.</span>{" "}
              {own.length > 1
                ? "sont supprimées et retirées des groupes qui les accordent : "
                : "est supprimée et retirée des groupes qui l'accordent : "}
              <span className="mono">{own.map((p) => p.code).join(", ")}</span>.
            </li>
          ) : null}
          <li>Seul le journal d'audit en garde la trace.</li>
        </ul>
      )}
      <p className="help-text">
        Pour couper son accès sans rien perdre, révoquez-la plutôt : la révocation est réversible.
      </p>
    </Modal>
  );
}
