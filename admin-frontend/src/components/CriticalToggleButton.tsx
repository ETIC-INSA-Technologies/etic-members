import { Button } from "./Button";

interface CriticalToggleButtonProps {
  /** Whether the entity currently carries the "critical" (is_system) tag. */
  isCritical: boolean;
  /** Disables the button while the toggle mutation is in flight. */
  busy: boolean;
  /** Object of the "Marquer … comme critique" tooltip, e.g. "ce groupe". */
  entityLabel: string;
  /** Locks the toggle with an explanatory tooltip (e.g. core permissions, whose
   * critical tag can never be removed — the backend refuses it too). */
  lockedReason?: string;
  onToggle: () => void;
}

/**
 * The super-administrateur-only button that adds or removes the "critical"
 * (is_system) tag on a group or permission. Both list pages render the exact
 * same control, so the label/tooltip wording lives here once.
 */
export function CriticalToggleButton({
  isCritical,
  busy,
  entityLabel,
  lockedReason,
  onToggle,
}: CriticalToggleButtonProps) {
  return (
    <Button
      size="sm"
      disabled={busy || !!lockedReason}
      onClick={onToggle}
      title={
        lockedReason ??
        (isCritical ? "Retirer le tag critique" : `Marquer ${entityLabel} comme critique`)
      }
    >
      {isCritical ? "Retirer critique" : "Marquer critique"}
    </Button>
  );
}
