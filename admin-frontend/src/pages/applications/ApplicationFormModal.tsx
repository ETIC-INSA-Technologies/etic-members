import { useState } from "react";
import { FormDialog, FormField, Input, Textarea } from "@etic-insa/ui";
import { toSnakeCode } from "../../utils/slug";
import { sameText } from "../../utils/formDirty";
import type { Application } from "../../types/api";

export interface ApplicationFormValues {
  code: string;
  name: string;
  description: string;
  base_url: string;
}

interface ApplicationFormModalProps {
  mode: "create" | "edit";
  initial?: Application;
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champs figés pendant
   * l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il aboutit.
   */
  onSubmit: (values: ApplicationFormValues) => Promise<unknown>;
  onClose: () => void;
}

/**
 * L'identité d'une application. Sa connexion SSO et ses droits se règlent depuis sa fiche
 * (`ApplicationDetailPage`), une fois l'application déclarée.
 */
export function ApplicationFormModal({ mode, initial, onSubmit, onClose }: ApplicationFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [baseUrl, setBaseUrl] = useState(initial?.base_url ?? "");
  const isCreate = mode === "create";

  return (
    <FormDialog
      modifie={
        !sameText(code, initial?.code) ||
        !sameText(name, initial?.name) ||
        !sameText(description, initial?.description) ||
        !sameText(baseUrl, initial?.base_url)
      }
      titre={isCreate ? "Déclarer une application" : "Modifier l'application"}
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() => onSubmit({ code, name, description, base_url: baseUrl })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField libelle="Code" obligatoire>
          <Input
            name="code"
            spellCheck={false}
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(toSnakeCode(e.target.value))}
            disabled={!isCreate}
          />
        </FormField>
        <FormField libelle="Nom affiché" obligatoire>
          <Input
            name="name"
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </FormField>
      </div>
      <FormField libelle="URL principale">
        <Input
          name="base_url"
          type="url"
          spellCheck={false}
          autoComplete="off"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://app.etic-insa.com"
        />
      </FormField>
      <FormField libelle="Description">
        <Textarea
          name="description"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </FormField>
      {isCreate ? (
        <p className="text-sm text-muted-foreground">
          Une fois l'application déclarée, configurez sa connexion SSO et ses droits depuis sa
          fiche.
        </p>
      ) : null}
    </FormDialog>
  );
}
