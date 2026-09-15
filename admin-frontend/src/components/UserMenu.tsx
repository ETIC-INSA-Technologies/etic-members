import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMenuKeyboard } from "../hooks/useMenuKeyboard";
import { ChevronsUpDownIcon, GearIcon, LogOutIcon, UserIcon } from "./Icons";

interface UserMenuProps {
  /** Avatar and display name, rendered inside the trigger. */
  preview: ReactNode;
  /** Own fiche (admin or « Mon profil »); omitted when the account has none to open. */
  profilePath: string | null;
  /** The account's own fiche is the page on screen: the trigger carries the highlight. */
  profileActive: boolean;
  showSettings: boolean;
  onLogout: () => void;
}

interface Entry {
  key: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  separated?: boolean;
}

/**
 * The account card at the foot of the sidebar, as a menu button: « Mon profil », « Paramètres »
 * and « Se déconnecter ». It replaces a row of three unrelated controls (a text button and two
 * icons) with one entry point; the theme switch stays next to it, one click away.
 *
 * The panel opens upwards and spans `.sidebar-footer-actions`, like the theme menu.
 */
export function UserMenu({ preview, profilePath, profileActive, showSettings, onLogout }: UserMenuProps) {
  const navigate = useNavigate();
  const menu = useMenuKeyboard();

  const entries: Entry[] = [
    ...(profilePath
      ? [{ key: "profile", label: "Mon profil", icon: <UserIcon />, onSelect: () => navigate(profilePath) }]
      : []),
    ...(showSettings
      ? [{ key: "settings", label: "Paramètres", icon: <GearIcon size={16} />, onSelect: () => navigate("/settings") }]
      : []),
    { key: "logout", label: "Se déconnecter", icon: <LogOutIcon />, onSelect: onLogout, separated: true },
  ];

  const select = (entry: Entry) => {
    menu.close();
    entry.onSelect();
  };

  return (
    <div className="user-menu" ref={menu.rootRef}>
      <button
        {...menu.toggleProps}
        type="button"
        className={`sidebar-user user-menu-toggle${profileActive ? " active" : ""}`}
        aria-label="Menu du compte"
        onClick={() => menu.setOpen((wasOpen) => !wasOpen)}
      >
        {preview}
        <ChevronsUpDownIcon className="sidebar-user-chevron" />
      </button>

      {menu.open ? (
        <div {...menu.menuProps} aria-label="Compte" className="theme-menu-panel popover-menu">
          {entries.map((entry, index) => (
            <button
              key={entry.key}
              ref={menu.itemRef(index)}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`theme-menu-item${entry.separated && index > 0 ? " is-separated" : ""}`}
              onClick={() => select(entry)}
            >
              {entry.icon}
              <span>{entry.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
