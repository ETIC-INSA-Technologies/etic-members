import { useEffect, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { AppShell, ErrorBanner, useAuthObjectUrl } from "@etic-insa/ui";
import type { AppShellAutreCompte, AppShellEntreeCompte, AppShellSection } from "@etic-insa/ui";
import {
  CalendarIcon,
  IdCardIcon,
  KeyRoundIcon,
  LayersIcon,
  LayoutGridIcon,
  ListIcon,
  ServerIcon,
  SettingsIcon,
  ShieldCheckIcon,
  UserIcon,
  UsersIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { chargerPhoto } from "./Avatar";
import { useOncePerPageShow } from "../hooks/useOncePerPageShow";
import { useMember } from "../hooks/useMembers";
import { useSsoProfileAccount } from "../hooks/useSsoProfileAccount";
import { ProfileCompletionDialog } from "./ProfileCompletionDialog";
import logoUrl from "../assets/etic-members.svg";
import { resumeSso } from "../auth/ssoResumeNavigation";
import { ADD_ACCOUNT_SEARCH, readSsoResume } from "../utils/ssoResume";
import { meDisplayName, meInitials } from "../utils/memberName";
import { ownMemberPath } from "../utils/ownMemberPath";
import {
  isProfilePromptDismissed,
  shouldPromptProfileCompletion,
} from "../utils/profileCompletion";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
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
      { to: "/permissions", label: "Permissions", icon: KeyRoundIcon, anyOf: ["eticmembers.access.manage"] },
      {
        to: "/applications",
        label: "Applications",
        icon: LayoutGridIcon,
        anyOf: ["eticmembers.access.manage"],
      },
    ],
  },
  {
    title: "Système",
    items: [
      { to: "/logs", label: "Logs", icon: ListIcon, anyOf: ["eticmembers.system.manage"] },
      { to: "/server", label: "Gestion serveur", icon: ServerIcon, anyOf: ["eticmembers.system.manage"] },
      // « Paramètres » n'est que dans le menu du compte, qui porte son état actif.
    ],
  },
];

const APPLICATION = {
  nom: "ETIC Members",
  sousTitre: "Administration",
  // Taille et alignement : ceux que la coquille donne à son logo. Le logo de l'application porte
  // déjà ses coins arrondis : pas de rounded-md, qui le rognerait.
  logo: <img src={logoUrl} alt="" />,
};

export function Layout() {
  const { me, hasPermission, logout, logoutAll, otherAccounts, setTheme, photoVersion } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const path = location.pathname;

  // Profile-completion prompt: shown once per login when required info is missing
  // ("Ignorer" silences it for the session — see utils/profileCompletion.ts).
  //
  // Satellite SSO held on an incomplete profile: the API sent the browser to
  // `/profile?resume=<its authorization URL>`. Once the prompt is answered (saved or ignored) —
  // or if there was nothing to prompt — go back to the API, which then issues the code. Only a
  // network failure keeps us here: it is shown rather than turned into a browser error page.
  // The profile asked for is then that of the account the application opens with.
  const ssoResume = readSsoResume(location.search);
  const ssoAccount = useSsoProfileAccount(ssoResume);
  const otherAccount = typeof ssoAccount === "object" ? ssoAccount : null;
  const [profilePromptClosed, setProfilePromptClosed] = useState(false);
  const isProfileMissing =
    ssoAccount === "active"
      ? !isProfilePromptDismissed() && shouldPromptProfileCompletion(me, hasPermission)
      : !!otherAccount;
  const showProfilePrompt = isProfileMissing && !profilePromptClosed;

  // Once per page display: not doubled by StrictMode, re-armed by a bfcache restore.
  const [ssoResumeError, setSsoResumeError] = useState<unknown>(null);
  const claimSsoResume = useOncePerPageShow();
  useEffect(() => {
    if (!ssoResume || showProfilePrompt || ssoAccount === "loading") return;
    if (!claimSsoResume()) return;
    resumeSso(ssoResume).catch((err) => setSsoResumeError(err));
  }, [ssoResume, ssoAccount, showProfilePrompt, claimSsoResume]);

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
  // Pages ouvertes par le menu du compte, qu'il marque comme actif : « Mon profil » et
  // « Paramètres » (absent de la navigation).
  const isAccountPageActive = isOwnProfileActive || path === "/settings";

  const photo = useAuthObjectUrl(
    me?.profile?.profile_picture_url ? `/members/${me.member_id}/photo` : null,
    chargerPhoto,
    photoVersion,
  );

  function isItemActive(to: string): boolean {
    // Own fiche: the account menu already carries the highlight, so don't light up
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

  // Keep only sections that still have at least one permitted item.
  const sections: AppShellSection[] = NAV_SECTIONS.map((section) => ({
    titre: section.title,
    liens: section.items
      .filter((item) => !item.anyOf || item.anyOf.some((p) => hasPermission(p)))
      .map((item) => ({
        libelle: item.label,
        href: item.to,
        icone: item.icon,
        actif: isItemActive(item.to),
      })),
  })).filter((section) => section.liens.length > 0);

  // Session expirée : le compte affiché est aussi dans la liste, mais la fenêtre de reconnexion
  // s'en charge.
  const others: AppShellAutreCompte[] = otherAccounts
    .filter((account) => account.memberId !== me?.member_id)
    .map((account) => ({
      id: account.memberId,
      nom: account.name,
      detail: account.email,
      initiales: account.initials,
      deconnecte: !account.token,
      onChoisir: () => navigate("/switch-account", { state: { memberId: account.memberId } }),
    }));

  const accountEntries: AppShellEntreeCompte[] = [
    ...(ownPath ? [{ libelle: "Mon profil", href: ownPath, icone: UserIcon }] : []),
    ...(hasPermission("eticmembers.settings.manage")
      ? [{ libelle: "Paramètres", href: "/settings", icone: SettingsIcon }]
      : []),
  ];

  return (
    <>
      <AppShell
        application={APPLICATION}
        sections={sections}
        compte={
          me
            ? {
                // "Prénom Nom" for a person, the role for a functional account.
                nom: meDisplayName(me),
                detail: me.email,
                initiales: meInitials(me),
                photo,
                actif: isAccountPageActive,
                entrees: accountEntries,
                autresComptes: others,
                onAjouterCompte: () =>
                  navigate({ pathname: "/login", search: ADD_ACCOUNT_SEARCH }),
                onSeDeconnecter: logout,
                onToutDeconnecter: logoutAll,
              }
            : undefined
        }
        theme={me ? { valeur: me.preferences?.theme ?? "system", onValeurChange: setTheme } : undefined}
        // Passé nu : la coquille lui donne les marges de `PageContainer` ; sans erreur, rien.
        bandeau={<ErrorBanner erreur={ssoResumeError} />}
      >
        <Outlet />
      </AppShell>

      {showProfilePrompt ? (
        <ProfileCompletionDialog
          account={otherAccount ?? undefined}
          onContinue={() => setProfilePromptClosed(true)}
        />
      ) : null}
    </>
  );
}
