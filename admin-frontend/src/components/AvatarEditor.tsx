import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Avatar } from "./Avatar";
import { AvatarCropDialog } from "./AvatarCropDialog";
import { PencilIcon, TrashIcon } from "./Icons";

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
 * Shared by `/profile` and the admin member detail page so both stay identical.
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
    <div className="avatar-wrap">
      <button
        type="button"
        className="avatar-edit"
        onClick={() => inputRef.current?.click()}
        disabled={uploading}
        title={editLabel}
        aria-label={editLabel}
      >
        <Avatar src={src} initials={initials} refreshKey={refreshKey} />
        <span className="avatar-edit-overlay" aria-hidden="true">
          <PencilIcon />
        </span>
        <label style={{ display: "none" }}>
          {editLabel}
          <input
            ref={inputRef}
            type="file"
            name="avatar-file"
            accept={ACCEPTED_TYPES}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) setPicked(file);
              // Reset so re-picking the same file fires `change` again.
              e.target.value = "";
            }}
          />
        </label>
      </button>
      {src ? (
        <button
          type="button"
          className="avatar-delete"
          onClick={onDelete}
          disabled={deleting}
          title={deleteLabel}
          aria-label={deleteLabel}
        >
          <TrashIcon size={12} />
        </button>
      ) : null}
      {/* Portal: rendered here, the dialog would inherit `.avatar-wrap`'s zero line-height
          and sit inside whatever form or dialog hosts the avatar. */}
      {picked
        ? createPortal(
            <AvatarCropDialog
              file={picked}
              onConfirm={(cropped) => {
                setPicked(null);
                onSelect(cropped);
              }}
              onCancel={() => setPicked(null)}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
