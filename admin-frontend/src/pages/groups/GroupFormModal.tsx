import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { PermissionPicker } from "../../components/PermissionPicker";
import { toSnakeCode } from "../../utils/slug";
import type { Group } from "../../types/api";

export interface GroupFormValues {
  code: string;
  name: string;
  description: string;
  /** Permission codes the group should end up with. */
  permissions: string[];
}

interface GroupFormModalProps {
  mode: "create" | "edit";
  initial?: Group;
  /** Codes already granted to the group, pre-checked in the picker. */
  initialPermissions?: string[];
  busy: boolean;
  error: unknown;
  onSubmit: (values: GroupFormValues) => void;
  onClose: () => void;
}

/** Wildcard permission of the superadmin group: revoking it would lock everyone out. */
const WILDCARD = "*";

export function GroupFormModal({
  mode,
  initial,
  initialPermissions,
  busy,
  error,
  onSubmit,
  onClose,
}: GroupFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [permissions, setPermissions] = useState<string[]>(initialPermissions ?? []);

  const isCreate = mode === "create";
  const lockWildcard = !isCreate && !!initial?.is_core;

  function togglePermission(permissionCode: string) {
    setPermissions((prev) =>
      prev.includes(permissionCode)
        ? prev.filter((c) => c !== permissionCode)
        : [...prev, permissionCode],
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ code, name, description, permissions });
  }

  return (
    <FormModal
      title={isCreate ? "Créer un groupe" : "Modifier le groupe"}
      formId="group-form"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <div className="field-row">
        <Field
          label="Code"
          htmlFor="code"
          required
          help="Snake case, non modifiable après création."
        >
          <input
            id="code"
            value={code}
            onChange={(e) => setCode(toSnakeCode(e.target.value))}
            disabled={mode === "edit"}
            required
            pattern="[a-z0-9_]+"
          />
        </Field>
        <Field label="Nom affiché" htmlFor="name" required>
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
      </div>
      <Field label="Description" htmlFor="description">
        <textarea
          id="description"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <PermissionPicker
        id="group"
        label="Droits du groupe"
        help={
          permissions.length > 0
            ? `${permissions.length} droit${permissions.length > 1 ? "s" : ""} sélectionné${permissions.length > 1 ? "s" : ""}.`
            : isCreate
              ? "Les droits peuvent aussi être associés après la création, depuis la fiche du groupe."
              : "Ce groupe n'accorde aucun droit."
        }
        selected={permissions}
        onToggle={togglePermission}
        // The group cannot exist without the wildcard, so its box stays locked.
        lockReason={(p) =>
          lockWildcard && p.code === WILDCARD
            ? "Droit indispensable au groupe superadministrateur : retrait impossible"
            : undefined
        }
      />
    </FormModal>
  );
}
