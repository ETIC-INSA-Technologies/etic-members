import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { SuperadminBadge } from "./StatusBadge";

interface NavItem {
  to: string;
  label: string;
  /** Shown if the user holds at least one of these permissions. Empty = always shown. */
  anyOf?: string[];
}

const NAV_ITEMS: NavItem[] = [
  { to: "/members", label: "Comptes membres", anyOf: ["members.read"] },
  { to: "/functional-accounts", label: "Comptes fonctionnels", anyOf: ["members.read"] },
  { to: "/groups", label: "Groupes", anyOf: ["groups.read"] },
  { to: "/permissions", label: "Permissions", anyOf: ["permissions.read"] },
  { to: "/applications", label: "Applications", anyOf: ["apps.read"] },
  { to: "/mandate", label: "Mandat", anyOf: ["board.read", "president.read"] },
  { to: "/poles", label: "Pôles", anyOf: ["settings.read", "settings.manage"] },
  { to: "/logs", label: "Logs", anyOf: ["logs.read"] },
  { to: "/server-errors", label: "Erreurs serveur", anyOf: ["logs.read"] },
];

export function Layout() {
  const { me, hasPermission, logout } = useAuth();

  const visibleItems = NAV_ITEMS.filter(
    (item) => !item.anyOf || item.anyOf.some((p) => hasPermission(p)),
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          ETIC Members
          <span>Administration</span>
        </div>
        <nav className="sidebar-nav">
          {visibleItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => `sidebar-link${isActive ? " active" : ""}`}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="text-muted" style={{ fontSize: 12, padding: "0 10px 8px" }}>
            {me?.first_name} {me?.last_name}{" "}
            {me?.is_superadmin ? <SuperadminBadge /> : null}
            <br />
            {me?.email}
          </div>
          <button type="button" className="btn btn-sm" style={{ width: "100%" }} onClick={logout}>
            Se déconnecter
          </button>
        </div>
      </aside>
      <div className="main-area">
        <Outlet />
      </div>
    </div>
  );
}
