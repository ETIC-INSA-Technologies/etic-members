import { useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { useMember } from "../hooks/useMembers";
import { Button } from "./Button";
import { Avatar } from "./Avatar";
import { ConfirmDialog } from "./ConfirmDialog";
import { ProfileCompletionDialog } from "./ProfileCompletionDialog";
import { memberDisplayName, memberInitials } from "../utils/memberName";
import { ownMemberPath } from "../utils/ownMemberPath";
import {
  isProfilePromptDismissed,
  shouldPromptProfileCompletion,
} from "../utils/profileCompletion";

interface NavItem {
  to: string;
  label: string;
  /** Shown if the user holds at least one of these permissions. Omit the field to always
   * show the item; an empty array hides it from everyone, superadmin included. */
  anyOf?: string[];
}

interface NavSection {
  title: string;
  items: NavItem[];
}

// Grouped by concern so related pages sit together: who's in the association,
// how it's organised, who can do what, and the technical/observability tools.
const NAV_SECTIONS: NavSection[] = [
  {
    title: "Membres",
    items: [
      { to: "/members", label: "Comptes membres", anyOf: ["eticmembers.members.read"] },
      {
        to: "/functional-accounts",
        label: "Comptes fonctionnels",
        anyOf: ["eticmembers.members.read"],
      },
    ],
  },
  {
    title: "Organisation",
    items: [
      {
        to: "/mandate",
        label: "Mandat",
        anyOf: ["eticmembers.org.read"],
      },
      {
        to: "/poles",
        label: "Pôles et postes",
        anyOf: ["eticmembers.org.read"],
      },
    ],
  },
  {
    title: "Accès & droits",
    items: [
      { to: "/groups", label: "Groupes", anyOf: ["eticmembers.access.manage"] },
      { to: "/permissions", label: "Permissions", anyOf: ["eticmembers.access.manage"] },
      { to: "/applications", label: "Applications", anyOf: ["eticmembers.access.manage"] },
    ],
  },
  {
    title: "Système",
    items: [
      { to: "/logs", label: "Logs", anyOf: ["eticmembers.system.manage"] },
      { to: "/server", label: "Gestion serveur", anyOf: ["eticmembers.system.manage"] },
    ],
  },
];

export function Layout() {
  const { me, hasPermission, logout } = useAuth();
  const location = useLocation();
  const [confirmLogout, setConfirmLogout] = useState(false);

  // Profile-completion prompt: shown once per login when required info is missing
  // ("Ignorer" silences it for the session — see utils/profileCompletion.ts).
  const [profilePromptClosed, setProfilePromptClosed] = useState(isProfilePromptDismissed);
  const showProfilePrompt =
    !profilePromptClosed && shouldPromptProfileCompletion(me, hasPermission);

  // Keep only sections that still have at least one permitted item.
  const visibleSections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) => !item.anyOf || item.anyOf.some((p) => hasPermission(p)),
    ),
  })).filter((section) => section.items.length > 0);

  const path = location.pathname;
  // The member detail page (/members/:id) serves both account types, so the URL alone
  // can't say which nav item to highlight. Read the member from the same query the page
  // uses (deduped, and served synchronously from cache when available) so the highlight
  // is derived reactively — no guess-then-correct flash as the detail loads.
  // L'UUID est exigé, pas un segment quelconque : /members/import est une page à part entière,
  // et la prendre pour une fiche membre déclencherait un GET /members/import (422).
  const memberId = path.match(/^\/members\/([0-9a-f-]{36})$/i)?.[1];
  const viewedAccountType = useMember(memberId).data?.account_type;

  // Clicking one's own name goes to the admin fiche when allowed, else to "Mon profil".
  const ownPath = ownMemberPath(me, hasPermission);
  const isOwnProfileActive = !!ownPath && path === ownPath;

  function isItemActive(to: string): boolean {
    // Own fiche: the footer link already carries the highlight, so don't light up
    // "Comptes membres" as well.
    if (isOwnProfileActive) return false;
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

  const userPreview = me ? (
    <>
      <Avatar
        size={32}
        initials={memberInitials(me)}
        src={me.profile_picture_url ? `/members/${me.member_id}/photo` : null}
      />
      <span className="sidebar-user-info">
        {/* "Prénom Nom" for a person, the role for a functional account. */}
        <span className="sidebar-user-name">{memberDisplayName(me)}</span>
      </span>
      {ownPath ? <ChevronIcon /> : null}
    </>
  ) : null;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        {/* Points at the landing route, which redirects to members or profile depending on
            permissions — the brand must not duplicate that decision. */}
        <Link className="sidebar-brand" to="/">
          ETIC Members
          <span>Administration</span>
        </Link>
        <nav className="sidebar-nav">
          {visibleSections.map((section) => (
            <div className="sidebar-section" key={section.title}>
              <div className="sidebar-section-title">{section.title}</div>
              {section.items.map((item) => (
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
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          {ownPath ? (
            <NavLink
              to={ownPath}
              title="Voir ma fiche"
              // Function form: React Router would otherwise auto-add its own "active" class,
              // which /members/:id would match on every other member's page too.
              className={() => `sidebar-user is-link${isOwnProfileActive ? " active" : ""}`}
            >
              {userPreview}
            </NavLink>
          ) : (
            <div className="sidebar-user">{userPreview}</div>
          )}
          <div className="sidebar-footer-actions">
            <Button size="sm" style={{ flex: 1 }} onClick={() => setConfirmLogout(true)}>
              Se déconnecter
            </Button>
            {hasPermission("eticmembers.settings.manage") ? (
              <NavLink
                to="/settings"
                title="Réglages"
                aria-label="Réglages"
                className={() => `btn btn-sm sidebar-gear${isItemActive("/settings") ? " active" : ""}`}
              >
                <GearIcon />
              </NavLink>
            ) : null}
          </div>
        </div>
      </aside>
      <div className="main-area">
        <Outlet />
      </div>

      {confirmLogout ? (
        <ConfirmDialog
          title="Se déconnecter"
          message="Voulez-vous vraiment vous déconnecter ?"
          confirmLabel="Se déconnecter"
          onConfirm={logout}
          onCancel={() => setConfirmLogout(false)}
        />
      ) : null}

      {showProfilePrompt ? (
        <ProfileCompletionDialog onContinue={() => setProfilePromptClosed(true)} />
      ) : null}
    </div>
  );
}

function ChevronIcon() {
  return (
    <svg
      className="sidebar-user-chevron"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}
