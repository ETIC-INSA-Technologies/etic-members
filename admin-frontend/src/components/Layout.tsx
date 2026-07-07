import { useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { SuperadminBadge } from "./StatusBadge";
import { MemberViewContext } from "./memberViewContext";
import type { AccountType } from "../types/api";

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
  { to: "/server", label: "Gestion serveur", anyOf: ["logs.read"] },
];

export function Layout() {
  const { me, hasPermission, logout } = useAuth();
  const location = useLocation();
  // Account type of the member currently open at /members/:id (both types share that
  // route); lets us highlight the right nav item. null when not on a member detail.
  const [viewedAccountType, setViewedAccountType] = useState<AccountType | null>(null);

  const visibleItems = NAV_ITEMS.filter(
    (item) => !item.anyOf || item.anyOf.some((p) => hasPermission(p)),
  );

  const path = location.pathname;
  // A member detail page (/members/:id) — distinct from the /members list itself.
  const onMemberDetail = /^\/members\/[^/]+$/.test(path);

  function isItemActive(to: string): boolean {
    // Both member lists must react to the detail page's account type, not just the URL.
    if (to === "/members") {
      return onMemberDetail ? viewedAccountType !== "functional" : path === "/members";
    }
    if (to === "/functional-accounts") {
      if (onMemberDetail) return viewedAccountType === "functional";
      return path === to || path.startsWith(`${to}/`);
    }
    // Default: active on the section root and any of its subpaths.
    return path === to || path.startsWith(`${to}/`);
  }

  return (
    <MemberViewContext.Provider value={{ setViewedAccountType }}>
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
              // Function form so React Router does not also auto-add its own "active" class
              // (which would highlight "Comptes membres" on a functional account's detail).
              className={() => `sidebar-link${isItemActive(item.to) ? " active" : ""}`}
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
    </MemberViewContext.Provider>
  );
}
