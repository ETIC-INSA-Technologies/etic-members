import { Button } from "./Button";

interface CritiqueToggleButtonProps {
  /** Whether the entity currently carries the "critique" (is_system) tag. */
  isCritique: boolean;
  /** Disables the button while the toggle mutation is in flight. */
  busy: boolean;
  /** Object of the "Marquer … comme critique" tooltip, e.g. "ce groupe". */
  entityLabel: string;
  /** Locks the toggle with an explanatory tooltip (e.g. core permissions, whose
   * critique tag can never be removed — the backend refuses it too). */
  lockedReason?: string;
  onToggle: () => void;
}

/**
 * The super-administrateur-only button that adds or removes the "critique"
 * (is_system) tag on a group or permission. Both list pages render the exact
 * same control, so the label/tooltip wording lives here once.
 */
export function CritiqueToggleButton({
  isCritique,
  busy,
  entityLabel,
  lockedReason,
  onToggle,
}: CritiqueToggleButtonProps) {
  return (
    <Button
      size="sm"
      disabled={busy || !!lockedReason}
      onClick={onToggle}
      title={
        lockedReason ??
        (isCritique ? "Retirer le tag critique" : `Marquer ${entityLabel} comme critique`)
      }
    >
      {isCritique ? "Retirer critique" : "Marquer critique"}
    </Button>
  );
}
