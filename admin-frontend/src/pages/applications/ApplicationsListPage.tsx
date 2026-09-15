import { useState } from "react";
import type { MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApplications } from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { Badge } from "../../components/Badge";
import { BoolBadge } from "../../components/StatusBadge";
import { Button } from "../../components/Button";
import { RowActions } from "../../components/RowActions";
import { PlusIcon } from "../../components/Icons";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ApplicationFormModal } from "./ApplicationFormModal";
import { ApplicationSecretDialog } from "./ApplicationSecretDialog";
import { isRowActivation } from "../../utils/rowActivation";
import { formatDateTime } from "../../utils/date";
import { previousSecretDeadline, rotateSecretMessage } from "./previousSecret";
import type { Application, ApplicationCreatedResponse } from "../../types/api";

export function ApplicationsListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <ApplicationsListPageContent />
    </RequirePermission>
  );
}

function ApplicationsListPageContent() {
  const applicationsQuery = useApplications();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [showCreate, setShowCreate] = useState(false);

  // SSO, redirect URIs, scopes, revocation and deletion live on the application's page: the
  // list only opens it, declares, and rotates a secret.
  function openApplication(e: MouseEvent<HTMLTableRowElement>, a: Application) {
    if (!isRowActivation(e)) return;
    navigate(`/applications/${a.id}`);
  }
  const [toRotate, setToRotate] = useState<Application | null>(null);
  // Le secret en clair vit ici le temps que l'utilisateur le copie — et dans `data` de la
  // mutation qui l'a obtenu, d'où le `reset()` à la fermeture (voir `closeRevealed`). Il n'est
  // jamais remis dans le cache de la liste, que `invalidate()` referait tourner.
  const [revealed, setRevealed] = useState<{
    application: ApplicationCreatedResponse;
    mode: "created" | "rotated";
  } | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["applications"] });

  const createMutation = useMutation({
    mutationFn: applicationsApi.create,
    onSuccess: (application) => {
      setShowCreate(false);
      // Seule occasion où le serveur livre le secret en clair : l'afficher immédiatement,
      // sans quoi il est perdu et l'application doit repasser par une régénération.
      setRevealed({ application, mode: "created" });
      invalidate();
    },
  });

  const rotateMutation = useMutation({
    mutationFn: (id: string) => applicationsApi.rotateSecret(id),
    onSuccess: (application) => {
      setToRotate(null);
      setRevealed({ application, mode: "rotated" });
      invalidate();
    },
  });

  // Fermer le dialogue du secret, c'est aussi l'oublier : les mutations de création et de
  // rotation gardent leur réponse (`data`, secret compris) tant qu'on ne les remet pas à zéro.
  function closeRevealed() {
    const created = revealed?.mode === "created" ? revealed.application.id : null;
    setRevealed(null);
    createMutation.reset();
    rotateMutation.reset();
    // A new application is not usable yet: carry on with its SSO and scopes, on its page.
    if (created) navigate(`/applications/${created}`);
  }

  return (
    <div className="page">
      <PageHeader
        title="Applications satellites"
        subtitle="Applications déclarées pouvant consommer l'API centrale."
        actions={
          <Button className="btn-icon" variant="primary" onClick={() => setShowCreate(true)}>
            <PlusIcon />
            Déclarer une application
          </Button>
        }
      />

      <div className="card">
        <QueryBoundary query={applicationsQuery} empty="Aucune application déclarée.">
          {(data) => (
            <div className="table-wrap">
              <table className="applications-table">
                <thead>
                  <tr>
                    <th>Nom</th>
                    <th className="col-code">Code</th>
                    <th className="col-url">URL</th>
                    <th>SSO</th>
                    <th>État</th>
                    <th className="col-actions" />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((a) => {
                    const previousDeadline = previousSecretDeadline(a);
                    return (
                      <tr key={a.id} className="clickable-row" onClick={(e) => openApplication(e, a)}>
                        <td>
                          {/* The link is the visible cue that the row opens the application. */}
                          <Link to={`/applications/${a.id}`}>{a.name}</Link>
                        </td>
                        <td className="mono col-code">{a.code}</td>
                        <td className="text-muted col-url" title={a.base_url || undefined}>
                          {a.base_url || "—"}
                        </td>
                        <td>
                          {/* Off is not an error: neutral, not red. */}
                          {a.sso_enabled && a.redirect_uris.length === 0 ? (
                            <Badge
                              variant="warning"
                              title="Aucune URL de retour : toute connexion SSO est refusée"
                            >
                              Incomplet
                            </Badge>
                          ) : a.sso_enabled ? (
                            <Badge variant="success">Activé</Badge>
                          ) : (
                            <Badge>Désactivé</Badge>
                          )}
                        </td>
                        <td>
                          <div className="inline-badges">
                            <BoolBadge value={a.is_active} trueLabel="Active" falseLabel="Révoquée" />
                            {previousDeadline ? (
                              <span className="overlap-badge">
                                <Badge
                                  variant="warning"
                                  title={`Ancien secret accepté jusqu'au ${formatDateTime(previousDeadline)} : l'invalider depuis la fiche`}
                                >
                                  Ancien secret
                                </Badge>
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <RowActions>
                          <Button
                            size="sm"
                            disabled={rotateMutation.isPending || !a.is_active}
                            onClick={() => setToRotate(a)}
                            title={
                              a.is_active
                                ? "Générer un nouveau secret d'application"
                                : "Application révoquée : réactivez-la d'abord"
                            }
                          >
                            Régénérer le secret
                          </Button>
                        </RowActions>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </QueryBoundary>
      </div>

      {showCreate ? (
        <ApplicationFormModal
          mode="create"
          busy={createMutation.isPending}
          error={createMutation.error}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          // Declared without SSO: it is enabled afterwards, from the application's page.
          onSubmit={(values) => createMutation.mutate({ ...values, sso_enabled: false })}
        />
      ) : null}

      {toRotate ? (
        <ConfirmDialog
          title="Régénérer le secret"
          message={rotateSecretMessage(toRotate)}
          confirmLabel="Régénérer"
          error={rotateMutation.error}
          busy={rotateMutation.isPending}
          onConfirm={() => rotateMutation.mutate(toRotate.id)}
          onCancel={() => {
            setToRotate(null);
            rotateMutation.reset();
          }}
        />
      ) : null}

      {revealed ? (
        <ApplicationSecretDialog
          application={revealed.application}
          mode={revealed.mode}
          onClose={closeRevealed}
        />
      ) : null}
    </div>
  );
}
