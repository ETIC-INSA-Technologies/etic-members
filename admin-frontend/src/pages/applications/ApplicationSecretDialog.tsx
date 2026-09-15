import { useState } from "react";
import { Modal } from "../../components/Modal";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CopyButton } from "../../components/CopyButton";
import { Field } from "../../components/Field";
import { API_BASE_URL } from "../../config";
import { useRevokePreviousSecret } from "../../hooks/useApplications";
import { formatDateTime } from "../../utils/date";
import { buildEnvSnippet } from "./envSnippet";
import { previousSecretDeadline, revokePreviousSecretMessage } from "./previousSecret";
import type { ApplicationCreatedResponse } from "../../types/api";

interface ApplicationSecretDialogProps {
  /** La réponse de création ou de rotation : le seul endroit où le secret existe en clair. */
  application: ApplicationCreatedResponse;
  /** `rotated` invalide un secret déjà déployé — ça mérite d'être dit. */
  mode: "created" | "rotated";
  onClose: () => void;
}

/**
 * Affiche le secret d'une application, l'unique fois où c'est possible.
 *
 * Le serveur n'en conserve que le hash SHA-256 (`applications.secret_hash`) : ni cette page ni
 * personne ne pourra le réafficher, la seule issue en cas de perte est une régénération. D'où
 * la mise en garde en tête, la copie à portée immédiate — la valeur seule *et* le bloc `.env`
 * complet — et un bouton de fermeture qui dit ce qu'il fait tant que rien n'a été copié.
 *
 * Les fermetures *implicites* (Échap, clic hors du dialogue, croix) demandent confirmation tant
 * que rien n'a été copié : elles n'ont pas de libellé pour porter la conséquence. Le dialogue de
 * confirmation prend la place du secret, on n'empile pas deux fenêtres (cf. useDraftUtility).
 *
 * Après une rotation, l'ancien secret reste accepté jusqu'à `previous_secret_expires_at` : s'il a
 * fuité, le dialogue permet de le couper tout de suite (confirmation obligatoire, même principe
 * de substitution des fenêtres).
 */
export function ApplicationSecretDialog({
  application,
  mode,
  onClose,
}: ApplicationSecretDialogProps) {
  const [copied, setCopied] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [previousRevoked, setPreviousRevoked] = useState(false);
  const revokePrevious = useRevokePreviousSecret();
  const previousDeadline = mode === "rotated" ? previousSecretDeadline(application) : null;
  const adminOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const envSnippet = buildEnvSnippet(application, API_BASE_URL, adminOrigin);

  function requestClose() {
    if (copied) onClose();
    else setConfirmClose(true);
  }

  if (confirmClose) {
    return (
      <ConfirmDialog
        title="Fermer sans copier le secret ?"
        message={
          <>
            Le secret de « {application.name} » ne sera plus jamais affiché. Si vous le fermez
            maintenant sans l'avoir copié, il faudra en régénérer un nouveau.
          </>
        }
        confirmLabel="Fermer sans copier"
        onConfirm={onClose}
        onCancel={() => setConfirmClose(false)}
      />
    );
  }

  if (confirmRevoke) {
    return (
      <ConfirmDialog
        title="Invalider l'ancien secret"
        message={revokePreviousSecretMessage(application.name)}
        confirmLabel="Invalider l'ancien secret"
        busy={revokePrevious.isPending}
        error={revokePrevious.error}
        onConfirm={() =>
          revokePrevious.mutate(application.id, {
            onSuccess: () => {
              setPreviousRevoked(true);
              setConfirmRevoke(false);
            },
          })
        }
        onCancel={() => {
          setConfirmRevoke(false);
          revokePrevious.reset();
        }}
      />
    );
  }

  return (
    <Modal
      title={mode === "created" ? "Application déclarée" : "Nouveau secret d'application"}
      onClose={requestClose}
      footer={
        // Le libellé porte la conséquence : fermer sans avoir copié rend le secret
        // irrécupérable, et c'est le seul endroit où le dire avant que ce soit fait.
        <Button variant="primary" onClick={onClose}>
          {copied ? "Terminé" : "Fermer sans copier"}
        </Button>
      }
    >
      <div className="alert alert-warning" role="alert">
        <strong>Ce secret n'est affiché qu'une seule fois.</strong> ETIC Members n'en conserve
        que l'empreinte : en cas de perte, il faudra en régénérer un nouveau.
        {mode === "rotated" ? (
          previousRevoked ? (
            " L'ancien secret est invalidé."
          ) : previousDeadline ? (
            <>
              {` L'ancien secret reste accepté jusqu'au ${formatDateTime(previousDeadline)} : déployez le nouveau avant cette échéance, le satellite recevra ensuite des 401. Si l'ancien secret a fuité, invalidez-le immédiatement :`}
              <div style={{ marginTop: 8 }}>
                <Button size="sm" variant="danger" onClick={() => setConfirmRevoke(true)}>
                  Invalider l'ancien secret maintenant
                </Button>
              </div>
            </>
          ) : (
            " L'ancien est déjà invalide — le satellite recevra des 401 jusqu'à la mise à jour de sa configuration."
          )
        ) : null}
      </div>

      <Field label={`Secret de « ${application.name} »`} htmlFor="app-secret">
        <div className="control-row">
          <input
            id="app-secret"
            className="mono"
            spellCheck={false}
            autoComplete="off"
            value={application.secret}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
          />
          <CopyButton
            value={application.secret}
            label="Copier le secret"
            size="md"
            onCopied={() => setCopied(true)}
          />
        </div>
      </Field>

      <Field
        label="Configuration du satellite"
        help="À stocker côté serveur du satellite uniquement : le secret ne doit jamais atteindre un navigateur, un bundle frontend ni un dépôt Git."
      >
        <div className="code-block-row">
          <pre className="mono code-block">
            {envSnippet}
          </pre>
          <CopyButton
            value={envSnippet}
            label="Copier le bloc .env"
            size="md"
            onCopied={() => setCopied(true)}
          />
        </div>
      </Field>
    </Modal>
  );
}
