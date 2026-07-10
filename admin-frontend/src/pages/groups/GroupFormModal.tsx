import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { CriticalLock } from "../../components/StatusBadge";
import { usePermissionPrefixes, usePermissions } from "../../hooks/usePermissions";
import { useAppLabel } from "../../hooks/useAppLabel";
import { toSnakeCode } from "../../utils/slug";
import type { Group } from "../../types/api";

export interface GroupFormValues {
  code: string;
  name: string;
  description: string;
  /** Permission codes to grant to the new group. Always empty in edit mode. */
  permissions: string[];
}

interface GroupFormModalProps {
  mode: "create" | "edit";
  initial?: Group;
  busy: boolean;
  error: unknown;
  onSubmit: (values: GroupFormValues) => void;
  onClose: () => void;
}

interface PermissionPickerProps {
  selected: string[];
  onToggle: (code: string) => void;
}

/**
 * Permission picker for a group being created. Its own component so the permission
 * catalogue is only fetched when the section is actually shown.
 */
function GroupPermissionPicker({ selected, onToggle }: PermissionPickerProps) {
  // Narrows the checkbox list to one application. The selection is untouched by the filter,
  // so permissions picked under one application stay selected while browsing another.
  const [appFilter, setAppFilter] = useState("");
  const appLabel = useAppLabel();
  const prefixesQuery = usePermissionPrefixes();
  // The whole catalogue, not one page: this is a picker, not a browsable list.
  const permissionsQuery = usePermissions({ limit: 200, app: appFilter || undefined });
  const permissions = permissionsQuery.data?.items ?? [];

  const help =
    selected.length > 0
      ? `${selected.length} droit${selected.length > 1 ? "s" : ""} sélectionné${selected.length > 1 ? "s" : ""}.`
      : "Les droits peuvent aussi être associés après la création, depuis la fiche du groupe.";

  return (
    <Field label="Droits du groupe" help={help}>
      <select
        aria-label="Limiter aux droits d'une application"
        value={appFilter}
        onChange={(e) => setAppFilter(e.target.value)}
        style={{ marginBottom: 8 }}
      >
        <option value="">Toutes les applications</option>
        {(prefixesQuery.data?.items ?? []).map((prefix) => (
          <option key={prefix} value={prefix}>
            {appLabel(prefix)}
          </option>
        ))}
      </select>
      <CheckboxPicker
        options={permissions.map((p) => ({
          key: p.code,
          label: (
            <>
              <span className="mono">{p.code}</span>
              {p.is_system ? <CriticalLock title="Droit critique" /> : null}
            </>
          ),
        }))}
        selected={selected}
        onToggle={onToggle}
        empty="Aucun droit disponible."
      />
    </Field>
  );
}

export function GroupFormModal({ mode, initial, busy, error, onSubmit, onClose }: GroupFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [permissions, setPermissions] = useState<string[]>([]);

  const isCreate = mode === "create";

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
      {/* Only on creation: an existing group's permissions are edited from its detail page,
          where they can be added and removed one by one. */}
      {isCreate ? (
        <GroupPermissionPicker selected={permissions} onToggle={togglePermission} />
      ) : null}
    </FormModal>
  );
}
