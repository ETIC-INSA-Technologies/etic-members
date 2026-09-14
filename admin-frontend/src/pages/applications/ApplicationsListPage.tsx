import { useState } from "react";
import type { MouseEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApplications, useRevokePreviousSecret } from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { BoolBadge } from "../../components/StatusBadge";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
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
import { previousSecretDeadline, revokePreviousSecretMessage } from "./previousSecret";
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
  const [showCreate, setShowCreate] = useState(false);

  function openEdit(e: MouseEvent<HTMLTableRowElement>, a: Application) {
    if (!isRowActivation(e)) return;
    setEditing(a);
  }
  const [editing, setEditing] = useState<Application | null>(null);
  const [toDelete, setToDelete] = useState<Application | null>(null);
  const [toRotate, setToRotate] = useState<Application | null>(null);
  const [toRevokePrevious, setToRevokePrevious] = useState<Application | null>(null);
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

  // Invalide lui-même le cache de la liste (hooks/useApplications.ts).
  const revokePreviousMutation = useRevokePreviousSecret();

  const updateMutation = useMutation({
    mutationFn: (values: {
      name: string;
      description: string;
      base_url: string;
      sso_enabled: boolean;
      redirect_uris: string[];
    }) => applicationsApi.update(editing!.id, values),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      applicationsApi.setActive(id, isActive),
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => applicationsApi.remove(id),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

  // Fermer le dialogue du secret, c'est aussi l'oublier : les mutations de création et de
  // rotation gardent leur réponse (`data`, secret compris) tant qu'on ne les remet pas à zéro.
  function closeRevealed() {
    setRevealed(null);
    createMutation.reset();
    rotateMutation.reset();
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
              <table>
                <thead>
                  <tr>
                    <th>Nom</th>
                    <th>Code</th>
                    <th>URL</th>
                    <th>SSO</th>
                    <th>État</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((a) => {
                    const previousDeadline = previousSecretDeadline(a);
                    return (
                      <tr key={a.id} className="clickable-row" onClick={(e) => openEdit(e, a)}>
                        <td>{a.name}</td>
                        <td className="mono">{a.code}</td>
                        <td className="text-muted">{a.base_url || "—"}</td>
                        <td>
                          <BoolBadge value={a.sso_enabled} trueLabel="Activé" falseLabel="—" />
                        </td>
                        <td>
                          <BoolBadge value={a.is_active} trueLabel="Active" falseLabel="Révoquée" />
                          {previousDeadline ? (
                            <p className="help-text">
                              Ancien secret accepté jusqu'au {formatDateTime(previousDeadline)}
                            </p>
                          ) : null}
                        </td>
                        <RowActions>
                          {previousDeadline ? (
                            <Button
                              size="sm"
                              disabled={revokePreviousMutation.isPending}
                              onClick={() => setToRevokePrevious(a)}
                              title="Couper tout de suite l'ancien secret, sans attendre l'échéance"
                            >
                              Invalider l'ancien secret
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            disabled={rotateMutation.isPending}
                            onClick={() => setToRotate(a)}
                            title="Générer un nouveau secret d'application"
                          >
                            Régénérer le secret
                          </Button>
                          <Button
                            size="sm"
                            disabled={toggleActiveMutation.isPending}
                            onClick={() =>
                              toggleActiveMutation.mutate({ id: a.id, isActive: !a.is_active })
                            }
                          >
                            {a.is_active ? "Révoquer" : "Réactiver"}
                          </Button>
                          <DeleteButton label="cette application" onClick={() => setToDelete(a)} />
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
          onSubmit={(values) => createMutation.mutate(values)}
        />
      ) : null}

      {editing ? (
        <ApplicationFormModal
          mode="edit"
          initial={editing}
          busy={updateMutation.isPending}
          error={updateMutation.error}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          // The modal always returns `code`, but PATCH forbids it (immutable field):
          // strip it before sending.
          onSubmit={({ code: _code, ...values }) => updateMutation.mutate(values)}
        />
      ) : null}

      {toRotate ? (
        <ConfirmDialog
          title="Régénérer le secret"
          message={
            <>
              Générer un nouveau secret pour « {toRotate.name} » ? L'actuel cessera
              immédiatement de fonctionner : l'application recevra des 401 jusqu'à ce que son{" "}
              <span className="mono">ETIC_APP_SECRET</span> soit mis à jour et redéployé.
            </>
          }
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

      {toRevokePrevious ? (
        <ConfirmDialog
          title="Invalider l'ancien secret"
          message={revokePreviousSecretMessage(toRevokePrevious.name)}
          confirmLabel="Invalider l'ancien secret"
          error={revokePreviousMutation.error}
          busy={revokePreviousMutation.isPending}
          onConfirm={() =>
            revokePreviousMutation.mutate(toRevokePrevious.id, {
              onSuccess: () => setToRevokePrevious(null),
            })
          }
          onCancel={() => {
            setToRevokePrevious(null);
            revokePreviousMutation.reset();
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

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer l'application"
          message={`Supprimer « ${toDelete.name} » ? Elle ne pourra plus appeler l'API.`}
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete.id)}
          onCancel={() => {
            setToDelete(null);
            deleteMutation.reset();
          }}
        />
      ) : null}
    </div>
  );
}
