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
    return <span className="text-muted">Aucune permission.</span>;
  }

  const groups = groupPermissions(permissions);

  return (
    <div className="permission-groups">
      {groups.map((group) => (
        <div className="permission-group" key={group.prefix}>
          <span className="permission-group-name">{group.prefix}</span>
          <div className="chip-list">
            {group.actions.length === 0 ? (
              <span className="chip">—</span>
            ) : (
              group.actions.map((action) => (
                <span className="chip" key={action}>
                  {action}
                </span>
              ))
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
