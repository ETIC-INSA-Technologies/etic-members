import { useState } from "react";
import { FormDialog, FormField, Input } from "@etic-insa/ui";
import { sameText } from "../../utils/formDirty";

export interface PoleFormValues {
  name: string;
}

interface PoleFormModalProps {
  mode: "create" | "edit";
  initial?: Partial<PoleFormValues>;
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champ figé pendant
   * l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il aboutit.
   */
  onSubmit: (values: PoleFormValues) => Promise<unknown>;
  onClose: () => void;
}

export function PoleFormModal({ mode, initial, onSubmit, onClose }: PoleFormModalProps) {
  const [name, setName] = useState(initial?.name ?? "");

  return (
    <FormDialog
      modifie={!sameText(name, initial?.name)}
      titre={mode === "edit" ? "Modifier le pôle" : "Créer un pôle"}
      taille="sm"
      libelleEnvoyer={mode === "edit" ? "Enregistrer" : "Créer"}
      envoiDesactive={!name.trim()}
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() => onSubmit({ name: name.trim() })}
    >
      <FormField
        libelle="Nom du pôle"
        obligatoire
        description={
          mode === "create" ? "Le code interne est dérivé automatiquement du nom." : undefined
        }
      >
        <Input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ex. Marketing"
        />
      </FormField>
    </FormDialog>
  );
}
