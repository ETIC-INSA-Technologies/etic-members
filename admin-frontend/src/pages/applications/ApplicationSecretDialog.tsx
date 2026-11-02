import { useState } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConfirmDialog,
  CopyButton,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupTextarea,
  formaterDateHeure,
} from "@etic-insa/ui";
import { API_BASE_URL } from "../../config";
import { useRevokePreviousSecret } from "../../hooks/useApplications";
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
  const markCopied = () => setCopied(true);

  if (confirmClose) {
    return (
      <ConfirmDialog
        ouvert
        onOuvertChange={(ouvert) => {
          if (!ouvert) setConfirmClose(false);
        }}
        titre="Fermer sans copier le secret ?"
        description={
          <>
            Le secret de « {application.name} » ne sera plus jamais affiché. Si vous le fermez
            maintenant sans l'avoir copié, il faudra en régénérer un nouveau.
          </>
        }
        libelleConfirmer="Fermer sans copier"
        onConfirmer={onClose}
      />
    );
  }

  if (confirmRevoke) {
    return (
      <ConfirmDialog
        ouvert
        onOuvertChange={(ouvert) => {
          if (!ouvert) {
            setConfirmRevoke(false);
            revokePrevious.reset();
          }
        }}
        titre="Invalider l'ancien secret"
        description={revokePreviousSecretMessage(application.name)}
        libelleConfirmer="Invalider l'ancien secret"
        onConfirmer={() =>
          revokePrevious.mutateAsync(application.id).then(() => setPreviousRevoked(true))
        }
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (copied) onClose();
        else setConfirmClose(true);
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {mode === "created" ? "Application déclarée" : "Nouveau secret d'application"}
          </DialogTitle>
        </DialogHeader>

        <Alert variant="warning">
          <AlertTitle>Ce secret n'est affiché qu'une seule fois.</AlertTitle>
          <AlertDescription>
            <p>
              ETIC Members n'en conserve que l'empreinte : en cas de perte, il faudra en régénérer
              un nouveau.
              {mode === "rotated"
                ? previousRevoked
                  ? " L'ancien secret est invalidé."
                  : previousDeadline
                    ? ` L'ancien secret reste accepté jusqu'au ${formaterDateHeure(previousDeadline)} : déployez le nouveau avant cette échéance, le satellite recevra ensuite des 401. Si l'ancien secret a fuité, invalidez-le immédiatement :`
                    : " L'ancien est déjà invalide — le satellite recevra des 401 jusqu'à la mise à jour de sa configuration."
                : null}
            </p>
            {mode === "rotated" && !previousRevoked && previousDeadline ? (
              <Button
                size="sm"
                variant="destructive"
                className="mt-2"
                onClick={() => setConfirmRevoke(true)}
              >
                Invalider l'ancien secret maintenant
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>

        <FormField libelle={`Secret de « ${application.name} »`}>
          <InputGroup>
            <InputGroupInput
              className="font-mono"
              spellCheck={false}
              autoComplete="off"
              value={application.secret}
              readOnly
              onFocus={(e) => e.currentTarget.select()}
            />
            <InputGroupAddon align="inline-end">
              <CopyButton
                valeur={application.secret}
                libelle="Copier le secret"
                onCopie={markCopied}
              />
            </InputGroupAddon>
          </InputGroup>
        </FormField>

        <FormField
          libelle="Configuration du satellite"
          description="À stocker côté serveur du satellite uniquement : le secret ne doit jamais atteindre un navigateur, un bundle frontend ni un dépôt Git."
        >
          <InputGroup>
            <InputGroupTextarea
              className="font-mono text-xs"
              spellCheck={false}
              rows={envSnippet.split("\n").length}
              wrap="off"
              value={envSnippet}
              readOnly
            />
            <InputGroupAddon align="block-end" className="justify-end">
              <CopyButton valeur={envSnippet} libelle="Copier le bloc .env" onCopie={markCopied} />
            </InputGroupAddon>
          </InputGroup>
        </FormField>

        <DialogFooter>
          {/* Le libellé porte la conséquence : fermer sans avoir copié rend le secret
              irrécupérable, et c'est le seul endroit où le dire avant que ce soit fait. */}
          <Button onClick={onClose}>{copied ? "Terminé" : "Fermer sans copier"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
