import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApplication, useApplicationPermissions } from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { Button } from "../../components/Button";
import { BackButton } from "../../components/BackButton";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CopyButton } from "../../components/CopyButton";
import { DetailItem } from "../../components/DetailItem";
import { ErrorBanner } from "../../components/ErrorBanner";
import { ArrowLeftIcon } from "../../components/Icons";
import { Loading } from "../../components/Loading";
import { RequirePermission } from "../../components/RequirePermission";
import { SectionCard } from "../../components/SectionCard";
import { BoolBadge, CriticalLock } from "../../components/StatusBadge";
import { useAuth } from "../../auth/AuthContext";
import { API_BASE_URL } from "../../config";
import { ApplicationFormModal } from "./ApplicationFormModal";
import { ApplicationPermissionsModal } from "./ApplicationPermissionsModal";
import { ApplicationSsoModal } from "./ApplicationSsoModal";
import type { ApplicationSsoValues } from "./ApplicationSsoModal";
import { authorizeUrl } from "./envSnippet";
import type { ApplicationPermissionItem } from "../../types/api";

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
        <Loading />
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

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <BackButton fallback="/applications" />
          <h1 style={{ marginTop: 12 }}>{application.name}</h1>
          <p className="mono">{application.code}</p>
        </div>
        <div className="header-actions">
          <Button onClick={() => setShowEdit(true)}>Modifier</Button>
        </div>
      </div>

      <SectionCard title="Informations">
        <div className="detail-grid">
          <DetailItem label="État">
            <BoolBadge value={application.is_active} trueLabel="Active" falseLabel="Révoquée" />
          </DetailItem>
          <DetailItem label="URL principale">{application.base_url || null}</DetailItem>
          <DetailItem label="Description">{application.description || null}</DetailItem>
        </div>
      </SectionCard>

      <SectionCard
        title="Connexion SSO"
        actions={<Button onClick={() => setShowSso(true)}>Configurer le SSO</Button>}
      >
        <div className="detail-grid">
          <DetailItem label="Connexion des membres via ETIC Members">
            <BoolBadge value={application.sso_enabled} trueLabel="Activée" falseLabel="Désactivée" />
          </DetailItem>
          <DetailItem label="URLs de retour">
            {application.redirect_uris.length > 0 ? (
              <ul className="mono" style={{ margin: 0, paddingLeft: 16 }}>
                {application.redirect_uris.map((uri) => (
                  <li key={uri}>{uri}</li>
                ))}
              </ul>
            ) : null}
          </DetailItem>
          {application.sso_enabled ? (
            <DetailItem label="ETIC_MEMBERS_AUTHORIZE_URL">
              <span className="mono">{ssoAuthorizeUrl}</span>{" "}
              <CopyButton value={ssoAuthorizeUrl} />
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
        <p className="help-text" style={{ marginTop: 0 }}>
          Les scopes de l'application : ils ouvrent les API d'ETIC Members (annuaire, lecture des
          droits…) et lui rendent visibles, chez ses utilisateurs, les droits d'un autre préfixe.
        </p>
        {permissionsQuery.isError ? (
          <ErrorBanner error={permissionsQuery.error} />
        ) : permissionsQuery.isLoading ? (
          <Loading />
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
                    ✕
                  </button>
                </span>
              );
            })}
            {attached.length === 0 ? (
              <span className="text-muted">Aucun droit rattaché.</span>
            ) : null}
          </div>
        )}
      </SectionCard>

      <SectionCard title={`Droits propres (préfixe ${application.code}.)`}>
        <p className="help-text" style={{ marginTop: 0 }}>
          Acquis sans rattachement. Ils se déclarent depuis Permissions et s'accordent aux membres
          via les groupes.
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
              <span className="text-muted">Aucune permission déclarée sous ce préfixe.</span>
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
