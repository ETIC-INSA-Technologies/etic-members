import { useRef, useState } from "react";
import { TooltipButton } from "@etic-insa/ui";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { AVATAR_SIZE, Avatar } from "./Avatar";
import { AvatarCropDialog } from "./AvatarCropDialog";

interface AvatarEditorProps {
  /** Authenticated photo path, or null when no photo is stored. */
  src: string | null;
  initials: string;
  /** Bump to force a re-fetch after an upload behind a stable `src`. */
  refreshKey?: unknown;
  /** False renders a plain, non-interactive avatar. */
  canEdit: boolean;
  uploading?: boolean;
  deleting?: boolean;
  onSelect: (file: File) => void;
  /** Called when the delete button is pressed; the caller confirms and performs the deletion. */
  onDelete: () => void;
  /** Wording differs between "ma photo" (profile) and "la photo" (admin view). */
  editLabel: string;
  deleteLabel: string;
}

const ACCEPTED_TYPES = "image/png,image/jpeg,image/webp";

/**
 * The profile picture as an editable control: clicking the avatar opens the file picker,
 * hovering reveals a pencil, and a photo can be removed through the small bin button. A
 * picked image goes through {@link AvatarCropDialog} first: `onSelect` receives the framed
 * square, never the raw file.
 * Shared by `/profile`, the profile-completion dialog and the admin member detail page so
 * they stay identical.
 */
export function AvatarEditor({
  src,
  initials,
  refreshKey,
  canEdit,
  uploading,
  deleting,
  onSelect,
  onDelete,
  editLabel,
  deleteLabel,
}: AvatarEditorProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  // The picked file waits here while the user frames it; only the cropped square is uploaded.
  const [picked, setPicked] = useState<File | null>(null);

  if (!canEdit) {
    return <Avatar src={src} initials={initials} refreshKey={refreshKey} />;
  }

  return (
    <div className="group/avatar-editor relative shrink-0">
      <TooltipButton
        variant="ghost"
        size="icon-sm"
        infobulle={editLabel}
        // Le rond entier est le bouton : ni fond ni marge de bouton autour de la photo.
        className="relative rounded-full p-0 hover:bg-transparent"
        style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}
        onClick={() => inputRef.current?.click()}
        disabled={uploading}
      >
        <Avatar src={src} initials={initials} refreshKey={refreshKey} />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-full bg-black/45 text-white opacity-0 transition-opacity group-hover/avatar-editor:opacity-100 group-focus-visible/button:opacity-100"
        >
          <PencilIcon className="size-5" />
        </span>
      </TooltipButton>
      <input
        ref={inputRef}
        type="file"
        name="avatar-file"
        accept={ACCEPTED_TYPES}
        hidden
        tabIndex={-1}
        aria-label={editLabel}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) setPicked(file);
          // Reset so re-picking the same file fires `change` again.
          e.target.value = "";
        }}
      />
      {src ? (
        <TooltipButton
          infobulle={deleteLabel}
          variant="outline"
          size="icon-xs"
          destructif
          // Discrète tant que la souris n'est pas sur la photo ; visible au clavier et au doigt.
          // Rouge dès qu'elle apparaît (`text-destructive` remplace le gris de `destructif`) :
          // dans une liste, une colonne de corbeilles reste grise ; seule ici, elle est déjà
          // révélée par le survol de la photo.
          // Fond opaque, au repos comme au survol et dans les deux thèmes : les fonds translucides
          // d'`outline` (dark:bg-input/30) et de `destructif` (hover:bg-destructive/10) laisseraient
          // voir la photo dessous. Même teinte, mélangée au fond de page plutôt que transparente.
          className="absolute -top-1 -right-1 rounded-full bg-background text-destructive opacity-0 transition-opacity group-hover/avatar-editor:opacity-100 hover:bg-[color-mix(in_oklch,var(--destructive)_10%,var(--background))] focus-visible:opacity-100 disabled:opacity-50 pointer-coarse:opacity-100 dark:bg-background dark:hover:bg-[color-mix(in_oklch,var(--destructive)_20%,var(--background))]"
          onClick={onDelete}
          disabled={deleting}
        >
          <Trash2Icon />
        </TooltipButton>
      ) : null}
      {/* Le Dialog de la bibliothèque a son propre portail ; rendu ici, dans l'arbre React
          d'un éventuel dialogue hôte (complétion du profil), il en est le dialogue imbriqué. */}
      {picked ? (
        <AvatarCropDialog
          file={picked}
          onConfirm={(cropped) => {
            setPicked(null);
            onSelect(cropped);
          }}
          onCancel={() => setPicked(null)}
        />
      ) : null}
    </div>
  );
}
