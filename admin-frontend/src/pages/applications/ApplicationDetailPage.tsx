import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  useApplication,
  useApplicationPermissions,
  useRevokePreviousSecret,
} from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { Button } from "../../components/Button";
import { DetailHeader } from "../../components/DetailHeader";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CopyButton } from "../../components/CopyButton";
import { DetailItem } from "../../components/DetailItem";
import { ErrorBanner } from "../../components/ErrorBanner";
import { ArrowLeftIcon, CloseIcon } from "../../components/Icons";
import { RequirePermission } from "../../components/RequirePermission";
import { SectionCard } from "../../components/SectionCard";
import { BoolBadge, CriticalLock } from "../../components/StatusBadge";
import { Badge } from "../../components/Badge";
import { useAuth } from "../../auth/AuthContext";
import { API_BASE_URL } from "../../config";
import { ApplicationDeleteDialog } from "./ApplicationDeleteDialog";
import { ApplicationFormModal } from "./ApplicationFormModal";
import { ApplicationPermissionsModal } from "./ApplicationPermissionsModal";
import { ApplicationSecretDialog } from "./ApplicationSecretDialog";
import { ApplicationSsoModal } from "./ApplicationSsoModal";
import type { ApplicationSsoValues } from "./ApplicationSsoModal";
import { authorizeUrl } from "./envSnippet";
import {
  previousSecretDeadline,
  revokeApplicationMessage,
  revokePreviousSecretMessage,
  rotateSecretMessage,
} from "./previousSecret";
import { formatDateTime } from "../../utils/date";
import type { ApplicationCreatedResponse, ApplicationPermissionItem } from "../../types/api";
import { SkeletonLine, SkeletonPage } from "../../components/Skeleton";

const CRITICAL_MANAGE = "eticmembers.critical.manage";

export function ApplicationDetailPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <ApplicationDetailPageContent />
    </RequirePermission>
  );
}

function ApplicationDetailPageContent() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManageCritical = hasPermission(CRITICAL_MANAGE);

  const applicationQuery = useApplication(id);
  const permissionsQuery = useApplicationPermissions(id);

  const [showEdit, setShowEdit] = useState(false);
  const [showSso, setShowSso] = useState(false);
  const [showPermissions, setShowPermissions] = useState(false);
  const [toDetach, setToDetach] = useState<ApplicationPermissionItem | null>(null);
  const navigate = useNavigate();
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmRevokePrevious, setConfirmRevokePrevious] = useState(false);
  // The plain secret only lives here while it is shown, as in the list (see its closeRevealed).
  const [rotated, setRotated] = useState<ApplicationCreatedResponse | null>(null);

  const invalidateApplication = () => queryClient.invalidateQueries({ queryKey: ["applications"] });
  const invalidatePermissions = () =>
    queryClient.invalidateQueries({ queryKey: ["application-permissions", id] });

  const updateMutation = useMutation({
    mutationFn: (values: { name: string; description: string; base_url: string }) =>
      applicationsApi.update(id as string, values),
    onSuccess: () => {
      setShowEdit(false);
      invalidateApplication();
    },
  });

  const activeMutation = useMutation({
    mutationFn: (isActive: boolean) => applicationsApi.setActive(id as string, isActive),
    onSuccess: () => {
      setConfirmRevoke(false);
      invalidateApplication();
    },
  });

  const rotateMutation = useMutation({
    mutationFn: () => applicationsApi.rotateSecret(id as string),
    onSuccess: (application) => {
      setConfirmRotate(false);
      setRotated(application);
      invalidateApplication();
    },
  });

  const revokePreviousMutation = useRevokePreviousSecret();

  const ssoMutation = useMutation({
    mutationFn: (values: ApplicationSsoValues) => applicationsApi.update(id as string, values),
    onSuccess: () => {
      setShowSso(false);
      invalidateApplication();
    },
  });

  // The modal hands back the permissions the application should end up with; the API only
  // attaches and detaches one at a time, so apply the difference with the current set.
  const permissionsMutation = useMutation({
    mutationFn: async (permissions: string[]) => {
      const before = new Set(permissionsQuery.data?.items.map((p) => p.code) ?? []);
      const after = new Set(permissions);
      for (const code of after) {
        if (!before.has(code)) await applicationsApi.attachPermission(id as string, code);
      }
      for (const code of before) {
        if (!after.has(code)) await applicationsApi.detachPermission(id as string, code);
      }
    },
    onSuccess: () => setShowPermissions(false),
    // Also on failure: part of the difference may already be applied, and the page must show
    // what the application really holds.
    onSettled: invalidatePermissions,
  });

  const detachMutation = useMutation({
    mutationFn: (code: string) => applicationsApi.detachPermission(id as string, code),
    onSuccess: () => {
      setToDetach(null);
      invalidatePermissions();
    },
  });

  if (applicationQuery.isLoading) {
    return (
      <div className="page">
        <SkeletonPage />
      </div>
    );
  }

  if (!applicationQuery.data) {
    return (
      <div className="page">
        <div className="alert alert-error">Application introuvable.</div>
        <Link className="btn btn-icon" to="/applications">
          <ArrowLeftIcon size={14} />
          Retour
        </Link>
      </div>
    );
  }

  const application = applicationQuery.data;
  const attached = permissionsQuery.data?.items ?? [];
  const own = permissionsQuery.data?.own ?? [];
  // Editing diffs against the current links: opening the modal before they are known would
  // pre-check nothing, and saving would then detach every scope.
  const permissionsReady = permissionsQuery.isSuccess;
  const adminOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const ssoAuthorizeUrl = authorizeUrl(API_BASE_URL, adminOrigin);
  const previousDeadline = previousSecretDeadline(application);

  return (
    <div className="page">
      <DetailHeader
        parent={{ label: "Applications", to: "/applications" }}
        title={application.name}
        badges={<BoolBadge value={application.is_active} trueLabel="Active" falseLabel="Révoquée" />}
        meta={<span className="mono">{application.code}</span>}
        actions={
          <>
            <Button onClick={() => setShowEdit(true)}>Modifier</Button>
            {application.is_active ? (
              // Reversible: a plain button; the definitive deletion lives in « Plus d'actions ».
              <Button onClick={() => setConfirmRevoke(true)}>Révoquer</Button>
            ) : (
              <Button disabled={activeMutation.isPending} onClick={() => activeMutation.mutate(true)}>
                Réactiver
              </Button>
            )}
          </>
        }
        overflow={[
          {
            label: "Supprimer définitivement cette application",
            danger: true,
            onSelect: () => setConfirmDelete(true),
          },
        ]}
      />

      {!application.is_active ? (
        <div className="alert alert-warning">
          Application révoquée : elle ne peut plus appeler l'API et la connexion SSO de ses
          membres échoue. « Réactiver » la rétablit avec son secret actuel.
        </div>
      ) : null}

      <SectionCard title="Informations">
        <div className="detail-grid">
          <DetailItem label="URL principale">{application.base_url || null}</DetailItem>
          <DetailItem label="Description">{application.description || null}</DetailItem>
        </div>
        {activeMutation.isError && !confirmRevoke ? <ErrorBanner error={activeMutation.error} /> : null}
      </SectionCard>

      <SectionCard
        title="Secret d'application"
        actions={
          <Button
            disabled={!application.is_active}
            title={application.is_active ? undefined : "Application révoquée : réactivez-la d'abord"}
            onClick={() => setConfirmRotate(true)}
          >
            Régénérer le secret
          </Button>
        }
      >
        <p className="help-text" style={{ margin: "0 0 10px" }}>
          Le secret d'application n'est affiché qu'une fois, à sa création ou à sa régénération.
          Perdu, il ne peut qu'être régénéré.
        </p>
        <div className="detail-grid">
          <DetailItem label="Ancien secret">
            {previousDeadline ? (
              <div className="inline-actions">
                <span>Accepté jusqu'au {formatDateTime(previousDeadline)}</span>
                <Button
                  size="sm"
                  disabled={revokePreviousMutation.isPending}
                  onClick={() => setConfirmRevokePrevious(true)}
                >
                  Invalider l'ancien secret
                </Button>
              </div>
            ) : (
              <span className="text-muted">
                {application.is_active
                  ? "Aucun : seul le secret actuel est accepté."
                  : "Aucun secret n'est accepté tant que l'application est révoquée."}
              </span>
            )}
          </DetailItem>
        </div>
      </SectionCard>

      <SectionCard
        title="Connexion SSO"
        actions={<Button onClick={() => setShowSso(true)}>Configurer le SSO</Button>}
      >
        {application.sso_enabled && application.redirect_uris.length === 0 ? (
          <div className="alert alert-warning">
            Aucune URL de retour déclarée : toute connexion SSO sera refusée tant qu'il n'y en a
            pas au moins une.
          </div>
        ) : null}
        <div className="detail-grid">
          <DetailItem label="Connexion des membres via ETIC Members">
            {application.sso_enabled ? (
              <Badge variant="success">Activé</Badge>
            ) : (
              <Badge>Désactivé</Badge>
            )}
          </DetailItem>
          <DetailItem label="URLs de retour">
            {application.redirect_uris.length > 0 ? (
              <ul className="mono" style={{ margin: 0, padding: 0, listStyle: "none" }}>
                {application.redirect_uris.map((uri) => (
                  <li key={uri}>{uri}</li>
                ))}
              </ul>
            ) : null}
          </DetailItem>
          {application.sso_enabled ? (
            <DetailItem label="URL d'autorisation">
              <div className="copyable">
                <span className="mono">{ssoAuthorizeUrl}</span>
                <CopyButton value={ssoAuthorizeUrl} label="Copier l'URL d'autorisation" />
              </div>
              <span className="cell-sub">
                Variable <span className="mono">ETIC_MEMBERS_AUTHORIZE_URL</span> de l'application
              </span>
            </DetailItem>
          ) : null}
        </div>
      </SectionCard>

      <SectionCard
        title="Droits rattachés"
        actions={
          <Button disabled={!permissionsReady} onClick={() => setShowPermissions(true)}>
            Gérer les droits
          </Button>
        }
      >
        <p className="help-text" style={{ margin: "0 0 10px" }}>
          Les scopes de l'application : ils ouvrent les API d'ETIC Members (annuaire, lecture des
          droits…) et lui rendent visibles, chez ses utilisateurs, les droits d'un autre préfixe.
        </p>
        {permissionsQuery.isError ? (
          <ErrorBanner error={permissionsQuery.error} />
        ) : permissionsQuery.isLoading ? (
          <SkeletonLine width="40%" />
        ) : (
          <div className="chip-list">
            {attached.map((p) => {
              const locked = p.is_system && !canManageCritical;
              return (
                <span className="chip" key={p.code} title={p.name}>
                  <span className="mono">{p.code}</span>
                  {p.is_system ? <CriticalLock title="Droit critique" /> : null}
                  <button
                    type="button"
                    aria-label={`Retirer ${p.code}`}
                    disabled={locked}
                    title={
                      locked ? `Droit critique : le retirer exige ${CRITICAL_MANAGE}` : undefined
                    }
                    onClick={() => setToDetach(p)}
                  >
                    <CloseIcon size={12} />
                  </button>
                </span>
              );
            })}
            {attached.length === 0 ? (
              <span className="text-muted empty-inline">Aucun droit rattaché.</span>
            ) : null}
          </div>
        )}
      </SectionCard>

      <SectionCard title="Droits propres">
        <p className="help-text" style={{ margin: "0 0 10px" }}>
          Acquises sans rattachement : ce sont les permissions{" "}
          <span className="mono">{application.code}.*</span>. Elles se déclarent depuis Permissions
          et s'accordent aux membres via les groupes.
        </p>
        {permissionsQuery.isSuccess ? (
          <div className="chip-list">
            {own.map((p) => (
              <span className="chip" key={p.code} title={p.name}>
                <span className="mono">{p.code}</span>
                {p.is_system ? <CriticalLock title="Droit critique" /> : null}
              </span>
            ))}
            {own.length === 0 ? (
              <span className="text-muted empty-inline">
                Aucune permission déclarée sous ce préfixe.
              </span>
            ) : null}
          </div>
        ) : null}
      </SectionCard>

      {showEdit ? (
        <ApplicationFormModal
          mode="edit"
          initial={application}
          busy={updateMutation.isPending}
          error={updateMutation.error}
          onClose={() => {
            setShowEdit(false);
            updateMutation.reset();
          }}
          // The modal always returns `code`, but PATCH forbids it (immutable field).
          onSubmit={({ code: _code, ...values }) => updateMutation.mutate(values)}
        />
      ) : null}

      {showSso ? (
        <ApplicationSsoModal
          application={application}
          busy={ssoMutation.isPending}
          error={ssoMutation.error}
          onClose={() => {
            setShowSso(false);
            ssoMutation.reset();
          }}
          onSubmit={(values) => ssoMutation.mutate(values)}
        />
      ) : null}

      {showPermissions ? (
        <ApplicationPermissionsModal
          application={application}
          initialPermissions={attached.map((p) => p.code)}
          canManageCritical={canManageCritical}
          busy={permissionsMutation.isPending}
          error={permissionsMutation.error}
          onClose={() => {
            setShowPermissions(false);
            permissionsMutation.reset();
          }}
          onSubmit={(permissions) => permissionsMutation.mutate(permissions)}
        />
      ) : null}

      {confirmDelete ? (
        <ApplicationDeleteDialog
          application={application}
          onDeleted={() => navigate("/applications", { replace: true })}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}

      {confirmRevoke ? (
        <ConfirmDialog
          title="Révoquer l'application"
          message={revokeApplicationMessage(application.name)}
          confirmLabel="Révoquer"
          error={activeMutation.error}
          busy={activeMutation.isPending}
          onConfirm={() => activeMutation.mutate(false)}
          onCancel={() => {
            setConfirmRevoke(false);
            activeMutation.reset();
          }}
        />
      ) : null}

      {confirmRotate ? (
        <ConfirmDialog
          title="Régénérer le secret"
          message={rotateSecretMessage(application)}
          confirmLabel="Régénérer"
          error={rotateMutation.error}
          busy={rotateMutation.isPending}
          onConfirm={() => rotateMutation.mutate()}
          onCancel={() => {
            setConfirmRotate(false);
            rotateMutation.reset();
          }}
        />
      ) : null}

      {confirmRevokePrevious ? (
        <ConfirmDialog
          title="Invalider l'ancien secret"
          message={revokePreviousSecretMessage(application.name)}
          confirmLabel="Invalider l'ancien secret"
          error={revokePreviousMutation.error}
          busy={revokePreviousMutation.isPending}
          onConfirm={() =>
            revokePreviousMutation.mutate(application.id, {
              onSuccess: () => setConfirmRevokePrevious(false),
            })
          }
          onCancel={() => {
            setConfirmRevokePrevious(false);
            revokePreviousMutation.reset();
          }}
        />
      ) : null}

      {rotated ? (
        <ApplicationSecretDialog
          application={rotated}
          mode="rotated"
          onClose={() => {
            setRotated(null);
            rotateMutation.reset();
          }}
        />
      ) : null}

      {toDetach ? (
        <ConfirmDialog
          title="Retirer le droit"
          message={
            <>
              Retirer <span className="mono">{toDetach.code}</span> à « {application.name} » ?
              L'application perd aussitôt ce qu'il lui ouvrait : ses appels concernés recevront
              des 403. Cette action est journalisée.
            </>
          }
          confirmLabel="Retirer"
          error={detachMutation.error}
          busy={detachMutation.isPending}
          onConfirm={() => detachMutation.mutate(toDetach.code)}
          onCancel={() => {
            setToDetach(null);
            detachMutation.reset();
          }}
        />
      ) : null}
    </div>
  );
}
