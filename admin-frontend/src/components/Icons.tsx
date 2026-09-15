import type { ReactNode } from "react";

/**
 * Line icons drawn in `currentColor`, so the caller's colour and font-size carry the
 * meaning. Each is a bare `<svg>`, `aria-hidden`, sized in px: the sense is carried by the
 * caller's label, never by the icon alone.
 *
 * Most are drawn on a 16px grid with a 1.5 stroke. {@link PencilIcon} keeps the 24px/2
 * grid of the sidebar glyphs it was drawn with — redrawing it would gain nothing a reader
 * could see, so the grid is documented rather than forced.
 *
 * Google's logo is *not* here: it is a third party's mark, its colours are deliberately
 * hardcoded rather than themed, and it lives with the login button that uses it.
 */

export interface IconProps {
  size?: number;
  /** A stable hook for CSS (colour on an active state, a transition). */
  className?: string;
}

/**
 * The 24px/2-stroke grid shared by the navigation and theme glyphs, which were drawn on it.
 * Only the grid differs from the 16px icons below: same `currentColor`, same `aria-hidden`.
 */
function Svg24({ size, className, children }: IconProps & { size: number; children: ReactNode }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** A plus sign: creating or adding something. Replaces the literal "+" that create buttons
 * used to prefix their label with — a glyph whose weight and alignment follow the font
 * rather than the icon set. */
export function PlusIcon({ size = 16 }: IconProps) {
  return (
    <svg
      className="plus-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      {/* Le CSS fait pivoter la croix d'un quart de tour au survol du bouton. Elle tourne sur
          son centre : les deux barres sont posées symétriquement autour de 8,8. */}
      <path
        d="M8 3.25v9.5M3.25 8h9.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A waste bin: deleting something for good. Drawn on the same 16px grid as the rest of the
 * set, so it lines up with the other icons at the same `size`. */
export function TrashIcon({ size = 16 }: IconProps) {
  return (
    <svg
      className="trash-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      {/* Couvercle = la barre ET la poignée qu'elle porte. Groupés, donc soulevés d'un seul
          bloc par le CSS au survol du bouton : une poignée qui resterait en place pendant que
          la barre se soulève flotterait dans le vide. Le pivot est l'extrémité droite. */}
      <g className="trash-icon-lid">
        <path
          d="M2.75 4.25h10.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M6.25 4.25V3a1 1 0 0 1 1-1h1.5a1 1 0 0 1 1 1v1.25"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
      <path
        d="M12.25 4.25v8A1.75 1.75 0 0 1 10.5 14h-5a1.75 1.75 0 0 1-1.75-1.75v-8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M6.5 7v4M9.5 7v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Tray with an arrow coming *in*: sending a file to the application (import, upload). */
export function UploadIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {/* Flèche séparée du plateau : le CSS la fait monter au survol du bouton — le plateau, lui,
          reste posé. C'est le fichier qui part, pas le bac. */}
      <path
        className="tray-icon-arrow"
        d="M8 10.75V2.5m0 0L5.25 5.25M8 2.5l2.75 2.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.75 10.25v1.5a1.75 1.75 0 0 0 1.75 1.75h7a1.75 1.75 0 0 0 1.75-1.75v-1.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Tray with an arrow coming *out*: taking a file away (download the sample CSV). */
export function DownloadIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {/* Même classe que <UploadIcon>, sens opposé : la flèche descend vers le plateau. Le CSS
          n'a pas à savoir laquelle des deux icônes il anime — il suit la flèche. */}
      <path
        className="tray-icon-arrow is-down"
        d="M8 2.5v8.25m0 0L5.25 8M8 10.75 10.75 8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.75 10.25v1.5a1.75 1.75 0 0 0 1.75 1.75h7a1.75 1.75 0 0 0 1.75-1.75v-1.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A drive with an arrow coming into it: taking a backup right now. */
export function BackupIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {/* Même geste que <DownloadIcon> : la flèche descend vers le réceptacle — ici le disque —
          pendant qu'il reste immobile. D'où la classe partagée, et aucune règle CSS de plus.
          Elle a de la marge avant de toucher le disque (pointe à 7,75 ; disque à 10,25). */}
      <path
        className="tray-icon-arrow is-down"
        d="M8 1.75v6m0 0L5.75 5.5M8 7.75 10.25 5.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2.25 10.25h11.5v2A1.75 1.75 0 0 1 12 14H4a1.75 1.75 0 0 1-1.75-1.75v-2Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M4.75 12.25h.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** An arrow pointing right: this line goes *into* that record. Reads as « vers » where a
 * sentence would not fit — a table cell, a badge caption. */
export function ArrowRightIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.75 8h10.5m0 0L9.5 4.25M13.25 8 9.5 11.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The mirror of {@link ArrowRightIcon} — same geometry, flipped — for going back. */
export function ArrowLeftIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M13.25 8H2.75m0 0L6.5 11.75M2.75 8 6.5 4.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The padlock glyph, shared by everything that marks something as locked: a critical
 * permission or group (`CriticalLock`), a group inherited from a position and therefore not
 * removable by hand. Defaults to 12px — it is read inside badges, not next to button labels.
 */
export function LockIcon({ size = 12 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="3.25"
        y="6.75"
        width="9.5"
        height="7"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      {/* Anse isolée du corps : sur le bouton de bascule (<CriticalToggleButton>), le CSS la
          soulève ou la referme au survol. Ailleurs — le cadenas d'un tag, d'une puce héritée —
          elle ne bouge pas : rien à cliquer, donc rien à animer.

          Montants courts (1,5 au lieu de 2) : plus l'anse est haute, plus son pied gauche reste
          au-dessus du corps une fois pivotée, et moins l'ouverture se voit. Écartement inchangé,
          donc l'arc reste un demi-cercle de rayon 2,25. */}
      <path
        className="lock-icon-shackle"
        d="M5.75 6.75V5.25a2.25 2.25 0 0 1 4.5 0v1.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** A shield: an item the application cannot function without. Sits beside {@link LockIcon}
 * in the badges, hence the same 12px default. */
export function ShieldIcon({ size = 12 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.75 3.25 3.5v3.75c0 2.9 1.95 5.15 4.75 6.25 2.8-1.1 4.75-3.35 4.75-6.25V3.5L8 1.75Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A pencil: editing in place (the overlay on a clickable avatar). Drawn on the 24px/2 grid
 * of the sidebar glyphs, not the 16px/1.5 one of the icons above — see the module docstring. */
export function PencilIcon({ size = 20 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

/** A sheet of paper with a folded corner: the CSV file itself. */
export function FileIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M9.25 1.75H4.5a1.75 1.75 0 0 0-1.75 1.75v9a1.75 1.75 0 0 0 1.75 1.75h7a1.75 1.75 0 0 0 1.75-1.75V5.75L9.25 1.75Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M9 2v3.5h4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A clipboard: copying a value. The sheet sits behind a clip at the top, the usual glyph of
 * "copy to clipboard" in developer tools. */
export function ClipboardIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M10.5 2.75h1.25A1.25 1.25 0 0 1 13 4v9.25a1.25 1.25 0 0 1-1.25 1.25h-7.5A1.25 1.25 0 0 1 3 13.25V4a1.25 1.25 0 0 1 1.25-1.25H5.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <rect
        x="5.5"
        y="1.5"
        width="5"
        height="2.5"
        rx="0.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A check mark: an action that just succeeded (a value copied). */
export function CheckIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.25 8.5 6.5 11.75l6.25-7.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A cross: closing a dialog or a drawer, removing a chip. Replaces the literal "✕". */
export function CloseIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 4l8 8M12 4l-8 8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** An exclamation mark: a state that needs attention without being a failure. */
export function AlertIcon({ size = 16, className }: IconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 3.5v5.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <circle cx="8" cy="12" r="1" fill="currentColor" />
    </svg>
  );
}

/** A right-pointing chevron: a row that leads somewhere (the sidebar account card). */
export function ChevronIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="m9 18 6-6-6-6" />
    </Svg24>
  );
}

/** Three bars: the button that opens the navigation drawer on mobile. */
export function MenuIcon({ size = 22, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Svg24>
  );
}

/** A gear: the platform settings. */
export function GearIcon({ size = 18, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </Svg24>
  );
}

/** Light theme. */
export function SunIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </Svg24>
  );
}

/** Theme that follows the operating system. */
export function MonitorIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </Svg24>
  );
}

/** Dark theme. */
export function MoonIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z" />
    </Svg24>
  );
}

/* --- Navigation (24px grid) --- */

/** People: the member accounts. */
export function UsersIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </Svg24>
  );
}

/** A badge: accounts tied to a role rather than a person. */
export function IdCardIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="2" />
      <path d="M15 9h3M15 13h3M6 16.5c.6-1.2 1.7-2 3-2s2.4.8 3 2" />
    </Svg24>
  );
}

/** A calendar: the mandate years. */
export function CalendarIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </Svg24>
  );
}

/** Stacked layers: poles and positions, the organisation chart. */
export function LayersIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="m12 2 10 5-10 5L2 7l10-5z" />
      <path d="m2 17 10 5 10-5M2 12l10 5 10-5" />
    </Svg24>
  );
}

/** A shield with a check: the permission groups. */
export function ShieldCheckIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </Svg24>
  );
}

/** A key: the permissions. */
export function KeyIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <circle cx="7.5" cy="15.5" r="5.5" />
      <path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3" />
    </Svg24>
  );
}

/** Four tiles: the satellite applications. */
export function GridIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
    </Svg24>
  );
}

/** Lines of text: the audit log. */
export function ListIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
    </Svg24>
  );
}

/** A rack: the server page. */
export function ServerIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <rect x="2" y="2" width="20" height="8" rx="2" />
      <rect x="2" y="14" width="20" height="8" rx="2" />
      <path d="M6 6h.01M6 18h.01" />
    </Svg24>
  );
}

/** A silhouette: one's own profile. */
export function UserIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <circle cx="12" cy="8" r="4" />
      <path d="M20 21a8 8 0 0 0-16 0" />
    </Svg24>
  );
}

/** A door with an arrow: signing out. */
export function LogOutIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
    </Svg24>
  );
}

/** Up and down chevrons: a control that opens a menu above or below it. */
export function ChevronsUpDownIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <path d="m7 15 5 5 5-5M7 9l5-5 5 5" />
    </Svg24>
  );
}

/** Three dots: more actions, in a menu. */
export function EllipsisIcon({ size = 16, className }: IconProps) {
  return (
    <Svg24 size={size} className={className}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </Svg24>
  );
}
