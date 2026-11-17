import { useState } from "react";
import { FormDialog, FormField, Input, Textarea } from "@etic-insa/ui";
import { sameText } from "../../utils/formDirty";
import type { Permission } from "../../types/api";

export interface PermissionFormValues {
  code: string;
  name: string;
  description: string;
}

interface PermissionFormModalProps {
  mode: "create" | "edit";
  initial?: Permission;
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champs figés pendant
   * l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il aboutit.
   */
  onSubmit: (values: PermissionFormValues) => Promise<unknown>;
  onClose: () => void;
}

export function PermissionFormModal({ mode, initial, onSubmit, onClose }: PermissionFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");

  return (
    <FormDialog
      modifie={
        !sameText(code, initial?.code) ||
        !sameText(name, initial?.name) ||
        !sameText(description, initial?.description)
      }
      titre={mode === "create" ? "Créer une permission" : "Modifier la permission"}
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() => onSubmit({ code, name, description })}
    >
      <FormField libelle="Code" obligatoire description="Convention : app.ressource.action">
        <Input
          name="code"
          value={code}
          onChange={(e) => setCode(e.target.value.trim().toLowerCase())}
          disabled={mode === "edit"}
          placeholder="app.ressource.action"
          pattern="[a-z0-9_]+(\.[a-z0-9_]+)+"
          className="font-mono"
        />
      </FormField>
      <FormField libelle="Nom affiché" obligatoire>
        <Input name="name" value={name} onChange={(e) => setName(e.target.value)} />
      </FormField>
      <FormField libelle="Description">
        <Textarea
          name="description"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </FormField>
    </FormDialog>
  );
}
