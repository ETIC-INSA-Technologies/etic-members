import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useOncePerPageShow } from "../hooks/useOncePerPageShow";
import { useMember } from "../hooks/useMembers";
import { Button } from "./Button";
import { Avatar } from "./Avatar";
import { ConfirmDialog } from "./ConfirmDialog";
import { ErrorBanner } from "./ErrorBanner";
import { ProfileCompletionDialog } from "./ProfileCompletionDialog";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { resumeSso } from "../auth/ssoResumeNavigation";
import { readSsoResume } from "../utils/ssoResume";
import { meDisplayName, meInitials } from "../utils/memberName";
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

/** `id` de la colonne latérale, pour l'`aria-controls` du bouton qui l'ouvre sur mobile. */
const SIDEBAR_ID = "app-sidebar";

export function Layout() {
  const { me, hasPermission, logout } = useAuth();
  const location = useLocation();
  const isMobile = useIsMobile();
  const [confirmLogout, setConfirmLogout] = useState(false);

  const path = location.pathname;

  // Sur mobile, la colonne latérale devient un tiroir. Son état n'est pas un booléen mais le
  // chemin sur lequel il a été ouvert : il se referme donc de lui-même à la moindre navigation
  // (lien du menu, fiche de l'utilisateur, marque…) et dès que la fenêtre repasse sur
  // ordinateur — sans effet de synchronisation, l'ouverture est simplement dérivée.
  const [openedOnPath, setOpenedOnPath] = useState<string | null>(null);
  const navOpen = isMobile && openedOnPath === path;
  const openNav = () => setOpenedOnPath(path);
  const closeNav = () => setOpenedOnPath(null);

  // Le focus suit le tiroir : sur le bouton « Fermer » à l'ouverture, retour sur le bouton
  // qui l'a ouvert à la fermeture — y compris une fermeture par navigation, où repartir du
  // haut de la page est le bon endroit.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (navOpen) {
      wasOpen.current = true;
      closeRef.current?.focus();
    } else if (wasOpen.current) {
      wasOpen.current = false;
      toggleRef.current?.focus();
    }
  }, [navOpen]);

  // Tiroir ouvert : Échap le referme, et la page derrière ne défile plus (on fait défiler le
  // menu, pas le contenu qu'il recouvre).
  useEffect(() => {
    if (!navOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenedOnPath(null);
    };
    window.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [navOpen]);

  // Profile-completion prompt: shown once per login when required info is missing
  // ("Ignorer" silences it for the session — see utils/profileCompletion.ts).
  const [profilePromptClosed, setProfilePromptClosed] = useState(isProfilePromptDismissed);
  const showProfilePrompt =
    !profilePromptClosed && shouldPromptProfileCompletion(me, hasPermission);

  // Satellite SSO held on an incomplete profile: the API sent the browser to
  // `/profile?resume=<its authorization URL>`. Once the prompt is answered (saved or ignored) —
  // or if there was nothing to prompt — go back to the API, which then issues the code. Only a
  // network failure keeps us here: it is shown rather than turned into a browser error page.
  const ssoResume = readSsoResume(location.search);
  // Once per page display: not doubled by StrictMode, re-armed by a bfcache restore.
  const [ssoResumeError, setSsoResumeError] = useState<unknown>(null);
  const claimSsoResume = useOncePerPageShow();
  useEffect(() => {
    if (!ssoResume || showProfilePrompt) return;
    if (!claimSsoResume()) return;
    resumeSso(ssoResume).catch((err) => setSsoResumeError(err));
  }, [ssoResume, showProfilePrompt, claimSsoResume]);

  // Keep only sections that still have at least one permitted item.
  const visibleSections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) => !item.anyOf || item.anyOf.some((p) => hasPermission(p)),
    ),
  })).filter((section) => section.items.length > 0);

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
        initials={meInitials(me)}
        src={me.profile?.profile_picture_url ? `/members/${me.member_id}/photo` : null}
      />
      <span className="sidebar-user-info">
        {/* "Prénom Nom" for a person, the role for a functional account. */}
        <span className="sidebar-user-name">{meDisplayName(me)}</span>
      </span>
      {ownPath ? <ChevronIcon /> : null}
    </>
  ) : null;

  const sidebarClass = `sidebar${isMobile ? " sidebar-drawer" : ""}${navOpen ? " open" : ""}`;

  return (
    <div className={`app-shell${isMobile ? " is-mobile" : ""}`}>
      {isMobile ? (
        // Point d'entrée du menu sur mobile : la colonne latérale n'est plus à l'écran.
        // `inert` pendant l'ouverture, comme le contenu : le tiroir est alors le seul monde.
        <header className="mobile-topbar" inert={navOpen}>
          <button
            type="button"
            ref={toggleRef}
            className="icon-btn mobile-nav-toggle"
            aria-label="Ouvrir le menu"
            aria-expanded={navOpen}
            aria-controls={SIDEBAR_ID}
            onClick={openNav}
          >
            <MenuIcon />
          </button>
          <Link className="mobile-topbar-brand" to="/">
            ETIC Members
          </Link>
        </header>
      ) : null}

      {isMobile ? (
        // Toujours rendu sur mobile, pour que son fondu accompagne le tiroir dans les deux sens.
        <div
          className={`nav-backdrop${navOpen ? " open" : ""}`}
          onClick={closeNav}
          aria-hidden="true"
        />
      ) : null}

      {/* Tiroir fermé : hors écran *et* `inert`, sinon ses liens resteraient atteignables au
          clavier et par les lecteurs d'écran depuis une position invisible. Sur ordinateur,
          `inert` est absent : la colonne est celle d'avant, exactement. */}
      <aside id={SIDEBAR_ID} className={sidebarClass} inert={isMobile && !navOpen}>
        {isMobile ? (
          <button
            type="button"
            ref={closeRef}
            className="icon-btn sidebar-close"
            aria-label="Fermer le menu"
            onClick={closeNav}
          >
            <CloseIcon />
          </button>
        ) : null}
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
            <ThemeSwitcher />
            {hasPermission("eticmembers.settings.manage") ? (
              <NavLink
                to="/settings"
                title="Réglages"
                aria-label="Réglages"
                className={() => `btn btn-sm sidebar-icon-btn${isItemActive("/settings") ? " active" : ""}`}
              >
                <GearIcon />
              </NavLink>
            ) : null}
          </div>
        </div>
      </aside>
      <div className="main-area" inert={navOpen}>
        {ssoResumeError ? (
          <div className="page" style={{ paddingBottom: 0, flex: "none" }}>
            <ErrorBanner error={ssoResumeError} />
          </div>
        ) : null}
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

/** Trois traits : le bouton qui ouvre le tiroir de navigation sur mobile. */
function MenuIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  );
}

/** La croix du bouton « Fermer le menu », dans le tiroir. */
function CloseIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6 6 18" />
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
