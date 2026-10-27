import { useEffect, useRef, useState } from "react";
import type { ComponentType } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useOncePerPageShow } from "../hooks/useOncePerPageShow";
import { useMember } from "../hooks/useMembers";
import { Avatar } from "./Avatar";
import { ConfirmDialog } from "./ConfirmDialog";
import { ErrorBanner } from "./ErrorBanner";
import { ProfileCompletionDialog } from "./ProfileCompletionDialog";
import { ThemeSwitcher } from "./ThemeSwitcher";
import {
  CalendarIcon,
  CloseIcon,
  GearIcon,
  GridIcon,
  IdCardIcon,
  KeyIcon,
  LayersIcon,
  ListIcon,
  MenuIcon,
  ServerIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "./Icons";
import type { IconProps } from "./Icons";
import { UserMenu } from "./UserMenu";
import logoUrl from "../assets/etic-logo.svg";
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
  icon: ComponentType<IconProps>;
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
      {
        to: "/members",
        label: "Comptes membres",
        icon: UsersIcon,
        anyOf: ["eticmembers.members.read"],
      },
      {
        to: "/functional-accounts",
        label: "Comptes fonctionnels",
        icon: IdCardIcon,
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
        icon: CalendarIcon,
        anyOf: ["eticmembers.org.read"],
      },
      {
        to: "/poles",
        label: "Pôles et postes",
        icon: LayersIcon,
        anyOf: ["eticmembers.org.read"],
      },
    ],
  },
  {
    title: "Accès & droits",
    items: [
      { to: "/groups", label: "Groupes", icon: ShieldCheckIcon, anyOf: ["eticmembers.access.manage"] },
      { to: "/permissions", label: "Permissions", icon: KeyIcon, anyOf: ["eticmembers.access.manage"] },
      {
        to: "/applications",
        label: "Applications",
        icon: GridIcon,
        anyOf: ["eticmembers.access.manage"],
      },
    ],
  },
  {
    title: "Système",
    items: [
      { to: "/logs", label: "Logs", icon: ListIcon, anyOf: ["eticmembers.system.manage"] },
      { to: "/server", label: "Gestion serveur", icon: ServerIcon, anyOf: ["eticmembers.system.manage"] },
      // Aussi dans le menu du compte ; ici, la page a un lien qui porte son état actif.
      { to: "/settings", label: "Paramètres", icon: GearIcon, anyOf: ["eticmembers.settings.manage"] },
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

  // « Mon profil » in the account menu opens the admin fiche when allowed, else /profile.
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
            <img className="brand-logo" src={logoUrl} alt="" width={24} height={24} />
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
            <CloseIcon size={20} />
          </button>
        ) : null}
        {/* Points at the landing route, which redirects to members or profile depending on
            permissions — the brand must not duplicate that decision. */}
        <Link className="sidebar-brand" to="/">
          <img className="brand-logo" src={logoUrl} alt="" width={28} height={28} />
          <span className="sidebar-brand-text">
            ETIC Members
            <span>Administration</span>
          </span>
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
                  <item.icon size={16} />
                  {item.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="sidebar-footer-actions">
            <UserMenu
              preview={userPreview}
              profilePath={ownPath}
              profileActive={isOwnProfileActive}
              showSettings={hasPermission("eticmembers.settings.manage")}
              onLogout={() => setConfirmLogout(true)}
            />
            <ThemeSwitcher />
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
