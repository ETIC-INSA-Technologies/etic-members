import { useState } from "react";
import type { ComponentType, KeyboardEvent } from "react";
import { useAuth } from "../auth/AuthContext";
import { useMenuKeyboard } from "../hooks/useMenuKeyboard";
import type { ThemePreference } from "../types/api";
import { CheckIcon, MonitorIcon, MoonIcon, SunIcon } from "./Icons";
import type { IconProps } from "./Icons";

const OPTIONS: { value: ThemePreference; label: string; Icon: ComponentType<IconProps> }[] = [
  { value: "light", label: "Clair", Icon: SunIcon },
  { value: "system", label: "Système", Icon: MonitorIcon },
  { value: "dark", label: "Sombre", Icon: MoonIcon },
];

/**
 * Choix du thème : un bouton carré à côté du menu du compte, dont l'icône montre le thème
 * du compte, et qui ouvre un petit menu vers le haut (Clair / Système / Sombre). Un menu plutôt
 * qu'un bouton qui fait défiler les thèmes : passer à « Système » ne change souvent rien à
 * l'écran, et un clic sans effet visible passerait pour un clic raté.
 *
 * Enregistré sur le compte (`PATCH /me/preferences`), sans permission requise.
 *
 * Le menu se positionne par rapport à `.sidebar-footer-actions` (voir index.css) : il couvre
 * la largeur de la rangée et ne déborde donc jamais de la colonne latérale.
 */
export function ThemeSwitcher() {
  const { me, setTheme } = useAuth();
  const [failed, setFailed] = useState(false);

  const current: ThemePreference = me?.preferences?.theme ?? "system";
  const currentIndex = OPTIONS.findIndex((option) => option.value === current);

  // À l'ouverture, le focus va sur le thème actif : Entrée seule referme sans rien changer. Le
  // message d'échec se referme lui aussi sur un clic ailleurs.
  const menu = useMenuKeyboard({
    initialIndex: currentIndex,
    floating: failed,
    onDismiss: () => setFailed(false),
  });

  if (!me) return null;

  const choose = (theme: ThemePreference) => {
    menu.close();
    setFailed(false);
    if (theme === current) return;
    setTheme(theme).catch(() => setFailed(true));
  };

  const onToggleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") setFailed(false);
    else if (event.key === "Escape" && failed) {
      event.stopPropagation();
      setFailed(false);
    }
    menu.toggleProps.onKeyDown(event);
  };

  const { label: currentLabel, Icon: CurrentIcon } = OPTIONS[currentIndex];

  return (
    <div className="theme-menu" ref={menu.rootRef}>
      <button
        {...menu.toggleProps}
        type="button"
        className="btn btn-sm sidebar-icon-btn theme-menu-toggle"
        aria-label={`Thème : ${currentLabel}`}
        title={`Thème : ${currentLabel}`}
        onClick={() => {
          setFailed(false);
          menu.setOpen((wasOpen) => !wasOpen);
        }}
        onKeyDown={onToggleKeyDown}
      >
        <CurrentIcon />
      </button>

      {menu.open ? (
        <div {...menu.menuProps} aria-label="Thème de l'interface" className="theme-menu-panel">
          {OPTIONS.map(({ value, label, Icon }, index) => {
            const checked = value === current;
            return (
              <button
                key={value}
                ref={menu.itemRef(index)}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                tabIndex={-1}
                className="theme-menu-item"
                onClick={() => choose(value)}
              >
                <Icon />
                <span>{label}</span>
                {checked ? <CheckIcon className="theme-menu-check" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {failed && !menu.open ? (
        <p className="theme-menu-error" role="alert">
          Thème non enregistré, réessayez.
        </p>
      ) : null}
    </div>
  );
}
