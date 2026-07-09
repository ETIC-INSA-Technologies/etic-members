import { AuthImage } from "./AuthImage";

interface AvatarProps {
  /** Authenticated photo path (e.g. `/members/{id}/photo`), or null when none is stored. */
  src?: string | null;
  /** Fallback shown when there is no photo — see {@link memberInitials}. */
  initials: string;
  /** Diameter in px. */
  size?: number;
  /** Bump to force a re-fetch after re-uploading a photo behind a stable `src`. */
  refreshKey?: unknown;
  className?: string;
}

/**
 * The single way a member's profile picture is displayed. The initials always sit in the
 * circle; the photo, when there is one, is layered on top. `AuthImage` renders an empty
 * transparent box while loading or on error, so the initials show through instead of a
 * blank grey disc.
 */
export function Avatar({ src, initials, size = 64, refreshKey, className }: AvatarProps) {
  return (
    <span
      className={["avatar", className].filter(Boolean).join(" ")}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
    >
      <span className="avatar-initials" aria-hidden="true">
        {initials}
      </span>
      {src ? <AuthImage className="avatar-img" src={src} refreshKey={refreshKey} /> : null}
    </span>
  );
}
