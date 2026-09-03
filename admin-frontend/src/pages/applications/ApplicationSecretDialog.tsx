import { useState } from "react";
import { Modal } from "../../components/Modal";
import { Button } from "../../components/Button";
import { CopyButton } from "../../components/CopyButton";
import { Field } from "../../components/Field";
import { API_BASE_URL } from "../../config";
import { buildEnvSnippet } from "./envSnippet";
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
 */
export function ApplicationSecretDialog({
  application,
  mode,
  onClose,
}: ApplicationSecretDialogProps) {
  const [copied, setCopied] = useState(false);
  const adminOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const envSnippet = buildEnvSnippet(application, API_BASE_URL, adminOrigin);

  return (
    <Modal
      title={mode === "created" ? "Application déclarée" : "Nouveau secret d'application"}
      onClose={onClose}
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
        {mode === "rotated"
          ? " L'ancien est déjà invalide — le satellite recevra des 401 jusqu'à la mise à jour de sa configuration."
          : ""}
      </div>

      <Field label={`Secret de « ${application.name} »`} htmlFor="app-secret">
        <div className="control-row">
          <input
            id="app-secret"
            className="mono"
            value={application.secret}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
          />
          <CopyButton value={application.secret} size="md" onCopied={() => setCopied(true)} />
        </div>
      </Field>

      <Field
        label="Configuration du satellite"
        help="À stocker côté serveur du satellite uniquement : le secret ne doit jamais atteindre un navigateur, un bundle frontend ni un dépôt Git."
      >
        <pre className="mono code-block">
          {envSnippet}
        </pre>
        <div className="control-row">
          <CopyButton
            value={envSnippet}
            label="Copier le bloc .env"
            onCopied={() => setCopied(true)}
          />
        </div>
      </Field>
    </Modal>
  );
}
