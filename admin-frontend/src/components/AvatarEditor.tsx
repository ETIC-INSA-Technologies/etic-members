import { useRef } from "react";
import { Avatar } from "./Avatar";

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
 * hovering reveals a pencil, and a photo can be removed through the small bin button.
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
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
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
              if (file) onSelect(file);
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
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6h18" />
            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}
