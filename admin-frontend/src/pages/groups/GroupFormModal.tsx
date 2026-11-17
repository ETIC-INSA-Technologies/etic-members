import { useState } from "react";
import { FormDialog, FormField, Input, Textarea } from "@etic-insa/ui";
import { PermissionPicker } from "../../components/PermissionPicker";
import { toSnakeCode } from "../../utils/slug";
import { sameSet, sameText } from "../../utils/formDirty";
import type { Group } from "../../types/api";

export interface GroupFormValues {
  code: string;
  name: string;
  description: string;
  /** Codes des droits que le groupe doit avoir à l'issue de l'enregistrement. */
  permissions: string[];
}

interface GroupFormModalProps {
  mode: "create" | "edit";
  initial?: Group;
  /** Codes déjà accordés au groupe, cochés à l'ouverture. */
  initialPermissions?: string[];
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champs figés pendant
   * l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il aboutit.
   */
  onSubmit: (values: GroupFormValues) => Promise<unknown>;
  onClose: () => void;
}

/** Droit joker du groupe superadministrateur : le retirer fermerait la porte à tout le monde. */
const WILDCARD = "*";

function permissionsHelp(count: number, isCreate: boolean) {
  if (count > 0) {
    const s = count > 1 ? "s" : "";
    return `${count} droit${s} sélectionné${s}.`;
  }
  return isCreate
    ? "Les droits peuvent aussi être associés après la création, depuis la fiche du groupe."
    : "Ce groupe n'accorde aucun droit.";
}

export function GroupFormModal({
  mode,
  initial,
  initialPermissions,
  onSubmit,
  onClose,
}: GroupFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [permissions, setPermissions] = useState<string[]>(initialPermissions ?? []);

  const isCreate = mode === "create";
  const lockWildcard = !isCreate && !!initial?.is_core;
  const modifie =
    !sameText(code, initial?.code) ||
    !sameText(name, initial?.name) ||
    !sameText(description, initial?.description) ||
    !sameSet(permissions, initialPermissions ?? []);

  return (
    <FormDialog
      modifie={modifie}
      titre={isCreate ? "Créer un groupe" : "Modifier le groupe"}
      taille="lg"
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() => onSubmit({ code, name, description, permissions })}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          libelle="Code"
          obligatoire
          description="Snake case, non modifiable après création."
        >
          <Input
            name="code"
            value={code}
            onChange={(e) => setCode(toSnakeCode(e.target.value))}
            disabled={!isCreate}
            pattern="[a-z0-9_]+"
          />
        </FormField>
        <FormField libelle="Nom affiché" obligatoire>
          <Input name="name" value={name} onChange={(e) => setName(e.target.value)} />
        </FormField>
      </div>
      <FormField libelle="Description">
        <Textarea
          name="description"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </FormField>
      <PermissionPicker
        label="Droits du groupe"
        help={permissionsHelp(permissions.length, isCreate)}
        selected={permissions}
        onSelectedChange={setPermissions}
        // Le groupe ne peut pas exister sans le joker : sa case reste figée.
        lockReason={(p) =>
          lockWildcard && p.code === WILDCARD
            ? "Droit indispensable au groupe superadministrateur : retrait impossible"
            : undefined
        }
      />
    </FormDialog>
  );
}
