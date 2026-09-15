import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { PermissionPicker } from "../../components/PermissionPicker";
import type { Application, Permission } from "../../types/api";

interface ApplicationPermissionsModalProps {
  application: Application;
  /** Codes already attached to the application, pre-checked in the picker. */
  initialPermissions: string[];
  /** Without `critical.manage`, critical permissions can be neither attached nor detached. */
  canManageCritical: boolean;
  busy: boolean;
  error: unknown;
  onSubmit: (permissions: string[]) => void;
  onClose: () => void;
}

/**
 * The permissions attached to an application (its scopes). `*` and the application's own
 * prefix are left out of the grid: the backend refuses both, since neither link would change
 * what the application sees.
 */
export function ApplicationPermissionsModal({
  application,
  initialPermissions,
  canManageCritical,
  busy,
  error,
  onSubmit,
  onClose,
}: ApplicationPermissionsModalProps) {
  const [permissions, setPermissions] = useState<string[]>(initialPermissions);

  function toggle(code: string) {
    setPermissions((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(permissions);
  }

  const exclude = (p: Permission) => p.code === "*" || p.code.startsWith(`${application.code}.`);

  return (
    <FormModal
      title="Droits de l'application"
      formId="app-permissions-form"
      size="wide"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <PermissionPicker
        id="app-permissions"
        label="Droits rattachés"
        help={
          <>
            {permissions.length > 0
              ? `${permissions.length} droit${permissions.length > 1 ? "s" : ""} sélectionné${permissions.length > 1 ? "s" : ""}. `
              : "Aucun droit rattaché. "}
            Les droits préfixés par <span className="mono">{application.code}.</span> lui sont
            acquis sans rattachement.
          </>
        }
        selected={permissions}
        onToggle={toggle}
        exclude={exclude}
        lockReason={(p) =>
          p.is_system && !canManageCritical
            ? "Droit critique : le rattacher ou le retirer exige eticmembers.critical.manage"
            : undefined
        }
      />
    </FormModal>
  );
}
