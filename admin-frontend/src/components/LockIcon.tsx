/**
 * The padlock glyph, shared by everything that marks something as locked: a critical
 * permission or group (`CriticalLock`), a group inherited from a position and therefore not
 * removable by hand. Draws in `currentColor`, so each caller sets the meaning through colour.
 */
export function LockIcon({ size = 12 }: { size?: number }) {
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
      <path
        d="M5.75 6.75V4.75a2.25 2.25 0 0 1 4.5 0v2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
