import { useState } from "react";
import type { ReactNode } from "react";
import { CheckboxPicker } from "./CheckboxPicker";
import { ErrorBanner } from "./ErrorBanner";
import { Field } from "./Field";
import { Loading } from "./Loading";
import { CriticalLock } from "./StatusBadge";
import { usePermissionPrefixes, usePermissions } from "../hooks/usePermissions";
import { useAppLabel } from "../hooks/useAppLabel";
import type { Permission } from "../types/api";

interface PermissionPickerProps {
  /** Distinct per form, so two pickers never share a filter id. */
  id: string;
  label: ReactNode;
  help?: ReactNode;
  selected: string[];
  onToggle: (code: string) => void;
  /** Permissions left out of the grid entirely (e.g. ones that cannot be picked here). */
  exclude?: (permission: Permission) => boolean;
  /** A reason locks the box in its current state and is shown as its tooltip. */
  lockReason?: (permission: Permission) => string | undefined;
}

/**
 * A permission set as a checkbox grid filtered by application. Its own component so the
 * permission catalogue is only fetched while the form holding it is open.
 */
export function PermissionPicker({
  id,
  label,
  help,
  selected,
  onToggle,
  exclude,
  lockReason,
}: PermissionPickerProps) {
  // Narrows the checkbox list to one application. The selection is untouched by the filter,
  // so permissions picked under one application stay selected while browsing another.
  const [appFilter, setAppFilter] = useState("");
  const appLabel = useAppLabel();
  const prefixesQuery = usePermissionPrefixes();
  // The whole catalogue, not one page: this is a picker, not a browsable list.
  const permissionsQuery = usePermissions({ limit: 200, app: appFilter || undefined });
  const permissions = (permissionsQuery.data?.items ?? []).filter((p) => !exclude?.(p));
  const filterId = `${id}-app-filter`;

  return (
    <Field label={label} help={help}>
      <label className="sr-only" htmlFor={filterId}>
        Limiter aux droits d'une application
      </label>
      <select
        id={filterId}
        name="app-filter"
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
      {permissionsQuery.isError ? (
        // Never "Aucun droit disponible." for a catalogue that failed to load.
        <ErrorBanner error={permissionsQuery.error} />
      ) : permissionsQuery.isLoading ? (
        <Loading />
      ) : (
      <CheckboxPicker
        className="checkbox-picker-permissions"
        options={permissions.map((p) => {
          const reason = lockReason?.(p);
          return {
            key: p.code,
            disabled: Boolean(reason),
            title: reason,
            label: (
              <span className="permission-option">
                <span className="permission-option-code">
                  <span className="mono">{p.code}</span>
                  {p.is_system ? <CriticalLock title="Droit critique" /> : null}
                </span>
                {p.name && p.name !== p.code ? (
                  <span className="permission-option-name">{p.name}</span>
                ) : null}
              </span>
            ),
          };
        })}
        selected={selected}
        onToggle={onToggle}
        empty="Aucun droit disponible."
      />
      )}
    </Field>
  );
}
