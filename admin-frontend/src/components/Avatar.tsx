import { AuthAvatar, cn } from "@etic-insa/ui";
import type { AuthImageCharger } from "@etic-insa/ui";
import { lireFichier } from "../api/files";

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

/** Diamètre par défaut d'une photo de profil, en px (fiche, profil, éditeur de photo). */
export const AVATAR_SIZE = 64;

// Un `<img src>` ne peut pas s'authentifier : les octets passent par l'API (jeton Bearer).
export const chargerPhoto: AuthImageCharger = lireFichier;

/**
 * The single way a member's profile picture is displayed: the `AuthAvatar` of @etic-insa/ui,
 * which keeps the initials while the photo is missing, loading or failing.
 */
export function Avatar({ src, initials, size = AVATAR_SIZE, refreshKey, className }: AvatarProps) {
  return (
    <AuthAvatar
      src={src}
      charger={chargerPhoto}
      cle={refreshKey}
      initiales={initials}
      // Le diamètre est libre (les tailles shadcn s'arrêtent à 40 px) ; les initiales suivent.
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
      className={cn("[&_[data-slot=avatar-fallback]]:text-[length:inherit] [&_[data-slot=avatar-fallback]]:font-semibold", className)}
    />
  );
}
