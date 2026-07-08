import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { useMember } from "../hooks/useMembers";
import { Button } from "./Button";
import { SuperadminBadge } from "./StatusBadge";

interface NavItem {
  to: string;
  label: string;
  /** Shown if the user holds at least one of these permissions. Empty = always shown. */
  anyOf?: string[];
}

const NAV_ITEMS: NavItem[] = [
  { to: "/members", label: "Comptes membres", anyOf: ["eticmembers.members.read"] },
  { to: "/functional-accounts", label: "Comptes fonctionnels", anyOf: ["eticmembers.members.read"] },
  { to: "/groups", label: "Groupes", anyOf: ["eticmembers.groups.read"] },
  { to: "/permissions", label: "Permissions", anyOf: ["eticmembers.permissions.read"] },
  { to: "/applications", label: "Applications", anyOf: ["eticmembers.apps.read"] },
  { to: "/mandate", label: "Mandat", anyOf: ["eticmembers.board.read", "eticmembers.president.read"] },
  { to: "/poles", label: "Pôles", anyOf: ["eticmembers.settings.read", "eticmembers.settings.manage"] },
  { to: "/logs", label: "Logs", anyOf: ["eticmembers.logs.read"] },
  { to: "/server", label: "Gestion serveur", anyOf: ["eticmembers.logs.read"] },
];

export function Layout() {
  const { me, hasPermission, logout } = useAuth();
  const location = useLocation();

  const visibleItems = NAV_ITEMS.filter(
    (item) => !item.anyOf || item.anyOf.some((p) => hasPermission(p)),
  );

  const path = location.pathname;
  // The member detail page (/members/:id) serves both account types, so the URL alone
  // can't say which nav item to highlight. Read the member from the same query the page
  // uses (deduped, and served synchronously from cache when available) so the highlight
  // is derived reactively — no guess-then-correct flash as the detail loads.
  const memberId = path.match(/^\/members\/([^/]+)$/)?.[1];
  const viewedAccountType = useMember(memberId).data?.account_type;

  function isItemActive(to: string): boolean {
    if (memberId) {
      // On a member detail: highlight strictly by account type, and nothing until it's
      // known (rather than defaulting to "Comptes membres" and overwriting it).
      if (to === "/members") return viewedAccountType === "person";
      if (to === "/functional-accounts") return viewedAccountType === "functional";
      return false;
    }
    // Default: active on the section root and any of its subpaths.
    return path === to || path.startsWith(`${to}/`);
  }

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
          <Button size="sm" style={{ width: "100%" }} onClick={logout}>
            Se déconnecter
          </Button>
        </div>
      </aside>
      <div className="main-area">
        <Outlet />
      </div>
    </div>
  );
}
