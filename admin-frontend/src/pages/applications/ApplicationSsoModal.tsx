import { useId, useState } from "react";
import {
  Alert,
  AlertDescription,
  Checkbox,
  Field,
  FieldLabel,
  FormDialog,
  FormField,
  Textarea,
} from "@etic-insa/ui";
import type { Application } from "../../types/api";

export interface ApplicationSsoValues {
  sso_enabled: boolean;
  redirect_uris: string[];
}

interface ApplicationSsoModalProps {
  application: Application;
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champs figés pendant
   * l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il aboutit.
   */
  onSubmit: (values: ApplicationSsoValues) => Promise<unknown>;
  onClose: () => void;
}

/** La connexion des membres à une application via ETIC Members, et ses URLs de retour. */
/** Les URLs de retour saisies : une par ligne, rognées, lignes vides ignorées. */
function parseRedirectUris(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function ApplicationSsoModal({ application, onSubmit, onClose }: ApplicationSsoModalProps) {
  const [ssoEnabled, setSsoEnabled] = useState(application.sso_enabled);
  const [redirectUris, setRedirectUris] = useState(application.redirect_uris.join("\n"));
  const ssoId = useId();

  // Les URLs sont comparées telles qu'elles partent.
  const uris = parseRedirectUris(redirectUris);
  const modifie =
    ssoEnabled !== application.sso_enabled ||
    uris.join("\n") !== application.redirect_uris.join("\n");

  return (
    <FormDialog
      modifie={modifie}
      titre="Connexion SSO"
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() =>
        onSubmit({
          sso_enabled: ssoEnabled,
          redirect_uris: uris,
        })
      }
    >
      <Field orientation="horizontal">
        <Checkbox
          id={ssoId}
          name="sso_enabled"
          checked={ssoEnabled}
          onCheckedChange={(checked) => setSsoEnabled(checked)}
        />
        <FieldLabel htmlFor={ssoId} className="font-normal">
          Autoriser la connexion des membres via ETIC Members (SSO)
        </FieldLabel>
      </Field>
      {ssoEnabled ? (
        <FormField
          libelle="URLs de retour SSO (une par ligne)"
          description="Comparaison exacte : l'application doit présenter exactement l'une de ces URLs (https obligatoire hors localhost, sans query ni fragment)."
        >
          <Textarea
            name="redirect_uris"
            className="font-mono"
            rows={3}
            spellCheck={false}
            autoComplete="off"
            value={redirectUris}
            onChange={(e) => setRedirectUris(e.target.value)}
            placeholder="https://app.etic-insa.com/auth/callback"
          />
        </FormField>
      ) : null}
      {ssoEnabled && redirectUris.trim() === "" ? (
        <Alert variant="warning" role="status">
          <AlertDescription>Sans URL de retour, toute connexion SSO sera refusée.</AlertDescription>
        </Alert>
      ) : null}
    </FormDialog>
  );
}
