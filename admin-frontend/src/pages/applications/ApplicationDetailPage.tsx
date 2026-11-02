import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Button,
  ConfirmDialog,
  CopyButton,
  DetailHeader,
  DetailItem,
  DetailList,
  ErrorBanner,
  PageContainer,
  QueryErrorBanner,
  RemovableBadge,
  SectionCard,
  Skeleton,
  StatusBadge,
  Toggletip,
  TooltipButton,
  formaterDateHeure,
} from "@etic-insa/ui";
import {
  useApplication,
  useApplicationPermissions,
  useRevokePreviousSecret,
} from "../../hooks/useApplications";
import { applicationsApi } from "../../api/applications";
import { DetailUnavailable } from "../../components/DetailUnavailable";
import { BoolBadge, CriticalLock } from "../../components/MemberBadges";
import { RequirePermission } from "../../components/RequirePermission";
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
import type {
  ApplicationCreatedResponse,
  ApplicationPermissionItem,
} from "../../types/api";

const CRITICAL_MANAGE = "eticmembers.critical.manage";

export function ApplicationDetailPage() {
  return (
    <RequirePermission anyOf={["eticmembers.access.manage"]}>
      <ApplicationDetailPageContent />
    </RequirePermission>
  );
}

/** Un droit en pastille : son code, son nom en explication (focalisable, ouverte aussi au
 * toucher), son cadenas s'il est critique ; `retrait` y ajoute la croix d'un droit rattaché. */
function PermissionChip({
  permission,
  retrait,
}: {
  permission: ApplicationPermissionItem;
  retrait?: { libelleRetirer: string; verrou?: string; onRetirer: () => void };
}) {
  const code =
    permission.name && permission.name !== permission.code ? (
      <Toggletip explication={permission.name}>{permission.code}</Toggletip>
    ) : (
      permission.code
    );
  const contenu = (
    <>
      {code}
      {permission.is_system ? <CriticalLock title="Droit critique" /> : null}
    </>
  );
  return retrait ? (
    <RemovableBadge className="font-mono" {...retrait}>
      {contenu}
    </RemovableBadge>
  ) : (
    <RemovableBadge className="font-mono">{contenu}</RemovableBadge>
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
  const [showDetach, setShowDetach] = useState(false);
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
    // The confirmation closes itself once the promise resolves.
    onSuccess: invalidatePermissions,
  });

  if (!applicationQuery.data) {
    return (
      <DetailUnavailable
        requete={applicationQuery}
        introuvable="Application introuvable."
        retour="/applications"
      />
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
    <PageContainer>
      <DetailHeader
        chemin={[{ libelle: "Applications", href: "/applications" }]}
        titre={application.name}
        badges={<BoolBadge value={application.is_active} trueLabel="Active" falseLabel="Révoquée" />}
        meta={<span className="font-mono text-xs">{application.code}</span>}
        tailleActions="lg"
        actions={
          <>
            <Button variant="outline" size="lg" onClick={() => setShowEdit(true)}>
              Modifier
            </Button>
            {application.is_active ? (
              // Reversible: a plain button; the definitive deletion lives in « Plus d'actions ».
              <Button variant="outline" size="lg" onClick={() => setConfirmRevoke(true)}>
                Révoquer
              </Button>
            ) : (
              <Button
                variant="outline"
                size="lg"
                disabled={activeMutation.isPending}
                onClick={() => activeMutation.mutate(true)}
              >
                Réactiver
              </Button>
            )}
          </>
        }
        actionsSecondaires={[
          {
            libelle: "Supprimer définitivement cette application",
            destructif: true,
            onChoisir: () => setConfirmDelete(true),
          },
        ]}
      />

      {!application.is_active ? (
        <Alert variant="warning">
          <AlertDescription>
            Application révoquée : elle ne peut plus appeler l'API et la connexion SSO de ses
            membres échoue. « Réactiver » la rétablit avec son secret actuel.
          </AlertDescription>
        </Alert>
      ) : null}

      <SectionCard titre="Informations">
        <div className="flex flex-col gap-4">
          <DetailList>
            <DetailItem libelle="URL principale">{application.base_url || null}</DetailItem>
            <DetailItem libelle="Description">{application.description || null}</DetailItem>
          </DetailList>
          <ErrorBanner erreur={confirmRevoke ? null : activeMutation.error} />
        </div>
      </SectionCard>

      <SectionCard
        titre="Secret d'application"
        description="Le secret d'application n'est affiché qu'une fois, à sa création ou à sa régénération. Perdu, il ne peut qu'être régénéré."
        actions={
          <TooltipButton
            variant="outline"
            verrou={
              application.is_active ? undefined : "Application révoquée : réactivez-la d'abord"
            }
            onClick={() => setConfirmRotate(true)}
          >
            Régénérer le secret
          </TooltipButton>
        }
      >
        <DetailList>
          <DetailItem libelle="Ancien secret">
            {previousDeadline ? (
              <span className="flex flex-wrap items-center gap-2">
                <span>Accepté jusqu'au {formaterDateHeure(previousDeadline)}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={revokePreviousMutation.isPending}
                  onClick={() => setConfirmRevokePrevious(true)}
                >
                  Invalider l'ancien secret
                </Button>
              </span>
            ) : (
              <span className="text-muted-foreground">
                {application.is_active
                  ? "Aucun : seul le secret actuel est accepté."
                  : "Aucun secret n'est accepté tant que l'application est révoquée."}
              </span>
            )}
          </DetailItem>
        </DetailList>
      </SectionCard>

      <SectionCard
        titre="Connexion SSO"
        actions={
          <Button variant="outline" onClick={() => setShowSso(true)}>
            Configurer le SSO
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {application.sso_enabled && application.redirect_uris.length === 0 ? (
            <Alert variant="warning">
              <AlertDescription>
                Aucune URL de retour déclarée : toute connexion SSO sera refusée tant qu'il n'y en
                a pas au moins une.
              </AlertDescription>
            </Alert>
          ) : null}
          <DetailList>
            <DetailItem libelle="Connexion des membres via ETIC Members">
              {application.sso_enabled ? (
                <StatusBadge ton="success">Activé</StatusBadge>
              ) : (
                <StatusBadge>Désactivé</StatusBadge>
              )}
            </DetailItem>
            <DetailItem libelle="URLs de retour">
              {application.redirect_uris.length > 0 ? (
                <ul className="flex flex-col gap-0.5 font-mono text-xs break-all">
                  {application.redirect_uris.map((uri) => (
                    <li key={uri}>{uri}</li>
                  ))}
                </ul>
              ) : null}
            </DetailItem>
            {application.sso_enabled ? (
              <DetailItem libelle="URL d'autorisation">
                <span className="flex items-center gap-1">
                  <span className="min-w-0 font-mono text-xs break-all">{ssoAuthorizeUrl}</span>
                  <CopyButton valeur={ssoAuthorizeUrl} libelle="Copier l'URL d'autorisation" />
                </span>
                <span className="block text-xs text-muted-foreground">
                  Variable <span className="font-mono">ETIC_MEMBERS_AUTHORIZE_URL</span> de
                  l'application
                </span>
              </DetailItem>
            ) : null}
          </DetailList>
        </div>
      </SectionCard>

      <SectionCard
        titre="Droits rattachés"
        description="Les scopes de l'application : ils ouvrent les API d'ETIC Members (annuaire, lecture des droits…) et lui rendent visibles, chez ses utilisateurs, les droits d'un autre préfixe."
        actions={
          <Button
            variant="outline"
            disabled={!permissionsReady}
            onClick={() => setShowPermissions(true)}
          >
            Gérer les droits
          </Button>
        }
      >
        {permissionsQuery.isError ? (
          <QueryErrorBanner requete={permissionsQuery} />
        ) : permissionsQuery.isLoading ? (
          <Skeleton className="h-4 w-2/5" />
        ) : attached.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun droit rattaché.</p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label="Droits rattachés">
            {attached.map((p) => (
              <li key={p.code}>
                <PermissionChip
                  permission={p}
                  retrait={{
                    libelleRetirer: `Retirer ${p.code}`,
                    verrou:
                      p.is_system && !canManageCritical
                        ? `Droit critique : le retirer exige ${CRITICAL_MANAGE}`
                        : undefined,
                    onRetirer: () => {
                      setToDetach(p);
                      setShowDetach(true);
                    },
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        titre="Droits propres"
        description={
          <>
            Acquises sans rattachement : ce sont les permissions{" "}
            <span className="font-mono">{application.code}.*</span>. Elles se déclarent depuis
            Permissions et s'accordent aux membres via les groupes.
          </>
        }
      >
        {permissionsQuery.isSuccess ? (
          own.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Aucune permission déclarée sous ce préfixe.
            </p>
          ) : (
            <ul className="flex flex-wrap gap-2" aria-label="Droits propres">
              {own.map((p) => (
                <li key={p.code}>
                  <PermissionChip permission={p} />
                </li>
              ))}
            </ul>
          )
        ) : null}
      </SectionCard>

      {showEdit ? (
        <ApplicationFormModal
          mode="edit"
          initial={application}
          onClose={() => {
            setShowEdit(false);
            updateMutation.reset();
          }}
          // The modal always returns `code`, but PATCH forbids it (immutable field).
          onSubmit={({ code: _code, ...values }) => updateMutation.mutateAsync(values)}
        />
      ) : null}

      {showSso ? (
        <ApplicationSsoModal
          application={application}
          onClose={() => {
            setShowSso(false);
            ssoMutation.reset();
          }}
          onSubmit={(values) => ssoMutation.mutateAsync(values)}
        />
      ) : null}

      {showPermissions ? (
        <ApplicationPermissionsModal
          application={application}
          initialPermissions={attached.map((p) => p.code)}
          canManageCritical={canManageCritical}
          onClose={() => {
            setShowPermissions(false);
            permissionsMutation.reset();
          }}
          onSubmit={(permissions) => permissionsMutation.mutateAsync(permissions)}
        />
      ) : null}

      {confirmDelete ? (
        <ApplicationDeleteDialog
          application={application}
          onDeleted={() => navigate("/applications", { replace: true })}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}

      <ConfirmDialog
        ouvert={confirmRevoke}
        onOuvertChange={(ouvert) => {
          setConfirmRevoke(ouvert);
          if (!ouvert) activeMutation.reset();
        }}
        titre="Révoquer l'application"
        description={revokeApplicationMessage(application.name)}
        libelleConfirmer="Révoquer"
        onConfirmer={() => activeMutation.mutateAsync(false)}
      />

      <ConfirmDialog
        ouvert={confirmRotate}
        onOuvertChange={(ouvert) => {
          setConfirmRotate(ouvert);
          // Après succès aussi : le secret est déjà dans `rotated`, la mutation l'oublie.
          if (!ouvert) rotateMutation.reset();
        }}
        titre="Régénérer le secret"
        description={rotateSecretMessage(application)}
        libelleConfirmer="Régénérer"
        onConfirmer={() => rotateMutation.mutateAsync()}
      />

      <ConfirmDialog
        ouvert={confirmRevokePrevious}
        onOuvertChange={(ouvert) => {
          setConfirmRevokePrevious(ouvert);
          if (!ouvert) revokePreviousMutation.reset();
        }}
        titre="Invalider l'ancien secret"
        description={revokePreviousSecretMessage(application.name)}
        libelleConfirmer="Invalider l'ancien secret"
        onConfirmer={() => revokePreviousMutation.mutateAsync(application.id)}
      />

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

      <ConfirmDialog
        ouvert={showDetach}
        onOuvertChange={(ouvert) => {
          // `toDetach` reste posé : le dialogue garde son texte pendant qu'il se referme.
          setShowDetach(ouvert);
          if (!ouvert) detachMutation.reset();
        }}
        titre="Retirer le droit"
        description={
          <>
            Retirer <span className="font-mono">{toDetach?.code}</span> à « {application.name} » ?
            L'application perd aussitôt ce qu'il lui ouvrait : ses appels concernés recevront des
            403. Cette action est journalisée.
          </>
        }
        libelleConfirmer="Retirer"
        onConfirmer={() => (toDetach ? detachMutation.mutateAsync(toDetach.code) : undefined)}
      />
    </PageContainer>
  );
}
