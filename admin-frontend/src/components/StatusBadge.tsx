import type { AccountType, MemberStatus } from "../types/api";
import { Badge } from "./Badge";
import type { BadgeVariant } from "./Badge";

const STATUS_LABEL: Record<MemberStatus, string> = {
  active: "Actif",
  alumni: "Alumni",
  disabled: "Désactivé",
};

const STATUS_VARIANT: Record<MemberStatus, BadgeVariant> = {
  active: "success",
  alumni: "neutral",
  disabled: "danger",
};

export function StatusBadge({ status }: { status: MemberStatus }) {
  return (
    <Badge variant={STATUS_VARIANT[status] ?? "neutral"}>{STATUS_LABEL[status] ?? status}</Badge>
  );
}

const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  person: "Personne",
  functional: "Compte fonctionnel",
};

const ACCOUNT_TYPE_VARIANT: Record<AccountType, BadgeVariant> = {
  person: "neutral",
  functional: "primary",
};

export function AccountTypeBadge({ accountType }: { accountType: AccountType }) {
  return (
    <Badge variant={ACCOUNT_TYPE_VARIANT[accountType] ?? "neutral"}>
      {ACCOUNT_TYPE_LABEL[accountType] ?? accountType}
    </Badge>
  );
}

export function BoolBadge({
  value,
  trueLabel,
  falseLabel,
}: {
  value: boolean;
  trueLabel: string;
  falseLabel: string;
}) {
  return <Badge variant={value ? "success" : "danger"}>{value ? trueLabel : falseLabel}</Badge>;
}

/**
 * Board-membership tag for a position. The label is always "CA": only the colour carries
 * the meaning — green when the holder sits on the Conseil d'administration, neutral
 * otherwise (never red, since being outside the board is not an error state). The tooltip
 * spells out which of the two it is.
 */
export function BoardBadge({ isBoard }: { isBoard: boolean }) {
  return (
    <Badge
      variant={isBoard ? "success" : "neutral"}
      title={isBoard ? "Membre du conseil d'administration" : "Hors conseil d'administration"}
    >
      CA
    </Badge>
  );
}

/** Tag shown next to a member's name when they are a super administrateur (holds `*`). */
export function SuperadminBadge() {
  return (
    <Badge variant="superadmin" title="Super administrateur — accès total">
      Superadmin
    </Badge>
  );
}

/** Tag marking a system-critical ("critique") group or permission. */
export function CritiqueBadge() {
  return (
    <Badge title="Élément critique du système — protégé contre la suppression">critique</Badge>
  );
}

/** Marks a group or permission the application cannot function without (hardcoded in its
 * code): it can never be deleted and its critique tag can never be removed, even by a
 * superadministrateur.
 *
 * An icon rather than a `<Badge>`: it usually sits next to the "critique" tag in the same
 * cell, and a second pill pushed the row onto a new line. A padlock reads as "locked"
 * without a word; the tooltip carries the full explanation. */
export function CoreLock() {
  return (
    <span
      className="core-lock"
      role="img"
      aria-label="Élément indispensable au fonctionnement de l'application"
      title="Élément indispensable au fonctionnement de l'application — suppression et retrait du tag critique impossibles"
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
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
    </span>
  );
}
