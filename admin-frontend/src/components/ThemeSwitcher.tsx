import { useEffect, useId, useRef, useState } from "react";
import type { JSX, KeyboardEvent } from "react";
import { useAuth } from "../auth/AuthContext";
import type { ThemePreference } from "../types/api";

const OPTIONS: { value: ThemePreference; label: string; Icon: () => JSX.Element }[] = [
  { value: "light", label: "Clair", Icon: SunIcon },
  { value: "system", label: "Système", Icon: MonitorIcon },
  { value: "dark", label: "Sombre", Icon: MoonIcon },
];

/**
 * Choix du thème : un bouton carré à côté de « Se déconnecter », dont l'icône montre le thème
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
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  const current: ThemePreference = me?.preferences?.theme ?? "system";
  const currentIndex = OPTIONS.findIndex((option) => option.value === current);

  // Menu ouvert ou message d'échec affiché : un clic ailleurs les referme.
  const floating = open || failed;
  useEffect(() => {
    if (!floating) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      setFailed(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [floating]);

  // À l'ouverture, le focus va sur le thème actif : Entrée seule referme sans rien changer.
  useEffect(() => {
    if (open) itemRefs.current[currentIndex]?.focus();
  }, [open, currentIndex]);

  if (!me) return null;

  const close = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  const choose = (theme: ThemePreference) => {
    close();
    setFailed(false);
    if (theme === current) return;
    setTheme(theme).catch(() => setFailed(true));
  };

  const focusItem = (index: number) => {
    const count = OPTIONS.length;
    itemRefs.current[(index + count) % count]?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "ArrowDown":
        focusItem(index + 1);
        break;
      case "ArrowUp":
        focusItem(index - 1);
        break;
      case "Home":
        focusItem(0);
        break;
      case "End":
        focusItem(OPTIONS.length - 1);
        break;
      case "Escape":
        // Arrêté ici : sur mobile, Échap refermerait sinon aussi le tiroir (Layout).
        close();
        break;
      case "Tab":
        setOpen(false);
        return; // le focus suit son cours
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const onToggleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setFailed(false);
      setOpen(true);
    } else if (event.key === "Escape" && failed) {
      event.stopPropagation();
      setFailed(false);
    }
  };

  const { label: currentLabel, Icon: CurrentIcon } = OPTIONS[currentIndex];

  return (
    <div className="theme-menu" ref={rootRef}>
      <button
        ref={toggleRef}
        type="button"
        className="btn btn-sm sidebar-icon-btn theme-menu-toggle"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Thème : ${currentLabel}`}
        title={`Thème : ${currentLabel}`}
        onClick={() => {
          setFailed(false);
          setOpen((wasOpen) => !wasOpen);
        }}
        onKeyDown={onToggleKeyDown}
      >
        <CurrentIcon />
      </button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label="Thème de l'interface"
          className="theme-menu-panel"
          onKeyDown={onMenuKeyDown}
        >
          {OPTIONS.map(({ value, label, Icon }, index) => {
            const checked = value === current;
            return (
              <button
                key={value}
                ref={(element) => {
                  itemRefs.current[index] = element;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                tabIndex={-1}
                className="theme-menu-item"
                onClick={() => choose(value)}
              >
                <Icon />
                <span>{label}</span>
                {checked ? <CheckIcon /> : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {failed && !open ? (
        <p className="theme-menu-error" role="alert">
          Thème non enregistré, réessayez.
        </p>
      ) : null}
    </div>
  );
}

function SunIcon() {
  return (
    <svg {...iconProps}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

function MonitorIcon() {
  return (
    <svg {...iconProps}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg {...iconProps}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg {...iconProps} className="theme-menu-check">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

const iconProps = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;
