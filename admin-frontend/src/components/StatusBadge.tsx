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

/**
 * The two protection markers, rendered as icons rather than `<Badge>` pills: an item can be
 * both critical *and* core, and two pills in one cell wrapped the row. They read as
 * a pair — the padlock says "protected", the shield says "the application itself depends on
 * this" — and each carries its explanation in a tooltip.
 */

/** Padlock: a system-critical (`is_system`) item, protected against deletion. `title` is
 * overridable so a form can name what is locked ("Droit critique", "Poste critique"). */
export function CriticalLock({
  title = "Élément critique du système — protégé contre la suppression",
}: {
  title?: string;
}) {
  return (
    <span className="critical-lock" role="img" aria-label={title} title={title}>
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

/** Shield: an item the application cannot function without (hardcoded in its code). It can
 * never be deleted and its critical tag can never be removed, even by a superadministrateur. */
export function CoreShield() {
  const title =
    "Élément indispensable au fonctionnement de l'application — suppression et retrait du tag critique impossibles";
  return (
    <span className="core-shield" role="img" aria-label={title} title={title}>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.75 3.25 3.5v3.75c0 2.9 1.95 5.15 4.75 6.25 2.8-1.1 4.75-3.35 4.75-6.25V3.5L8 1.75Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
