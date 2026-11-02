import { Fragment } from "react";
import { Badge } from "@etic-insa/ui";

interface PermissionGroupsProps {
  permissions: string[];
}

interface PermissionGroup {
  prefix: string;
  actions: string[];
}

/**
 * Regroupe une liste de permissions (`app.resource.action`) par application, c.-à-d. le
 * premier segment (avant le premier point). Le reste de la permission est affiché tel quel.
 * Ex : ["eticmembers.members.read", "eticmembers.system.manage", "eticdocs.manage"]
 *   -> [{ prefix: "eticmembers", actions: ["logs.read", "members.read"] },
 *       { prefix: "eticdocs", actions: ["manage"] }]
 * Les permissions sans point sont regroupées sous leur propre nom.
 */
function groupPermissions(permissions: string[]): PermissionGroup[] {
  const groups = new Map<string, string[]>();
  for (const permission of permissions) {
    const dot = permission.indexOf(".");
    const prefix = dot === -1 ? permission : permission.slice(0, dot);
    const action = dot === -1 ? "" : permission.slice(dot + 1);
    const actions = groups.get(prefix) ?? [];
    if (action && !actions.includes(action)) {
      actions.push(action);
    }
    groups.set(prefix, actions);
  }
  return Array.from(groups.entries())
    .map(([prefix, actions]) => ({ prefix, actions: actions.sort() }))
    .sort((a, b) => a.prefix.localeCompare(b.prefix));
}

export function PermissionGroups({ permissions }: PermissionGroupsProps) {
  if (permissions.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucune permission.</p>;
  }

  const groups = groupPermissions(permissions);

  return (
    <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2">
      {groups.map((group) => (
        <Fragment key={group.prefix}>
          <dt className="font-mono text-sm font-medium">{group.prefix}</dt>
          <dd className="flex flex-wrap gap-1.5">
            {group.prefix === "*" ? (
              // Le joker du superadministrateur : un tiret laisserait croire à une absence.
              <span className="text-sm text-muted-foreground">Toutes les permissions</span>
            ) : group.actions.length === 0 ? (
              <span className="text-sm text-muted-foreground">—</span>
            ) : (
              group.actions.map((action) => (
                <Badge key={action} variant="secondary" className="font-mono">
                  {action}
                </Badge>
              ))
            )}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
