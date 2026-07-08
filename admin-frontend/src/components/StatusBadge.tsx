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
 * Board-membership tag for a position: green when the holder sits on the Conseil
 * d'administration, neutral (never red — it is not an error state) otherwise.
 */
export function BoardBadge({ isBoard }: { isBoard: boolean }) {
  return isBoard ? (
    <Badge variant="success" title="Membre du conseil d'administration">
      CA
    </Badge>
  ) : (
    <Badge variant="neutral" title="Hors conseil d'administration">
      Hors CA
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
