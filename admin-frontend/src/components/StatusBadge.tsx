import type { AccountType, MemberStatus } from "../types/api";

const STATUS_LABEL: Record<MemberStatus, string> = {
  active: "Actif",
  alumni: "Alumni",
  disabled: "Désactivé",
  pending: "En attente",
};

const STATUS_CLASS: Record<MemberStatus, string> = {
  active: "badge-success",
  alumni: "badge",
  disabled: "badge-danger",
  pending: "badge-warning",
};

export function StatusBadge({ status }: { status: MemberStatus }) {
  return <span className={`badge ${STATUS_CLASS[status]}`}>{STATUS_LABEL[status] ?? status}</span>;
}

const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  person: "Personne",
  functional: "Compte fonctionnel",
};

const ACCOUNT_TYPE_CLASS: Record<AccountType, string> = {
  person: "badge",
  functional: "badge-primary",
};

export function AccountTypeBadge({ accountType }: { accountType: AccountType }) {
  return (
    <span className={`badge ${ACCOUNT_TYPE_CLASS[accountType]}`}>
      {ACCOUNT_TYPE_LABEL[accountType] ?? accountType}
    </span>
  );
}

export function BoolBadge({ value, trueLabel, falseLabel }: { value: boolean; trueLabel: string; falseLabel: string }) {
  return (
    <span className={`badge ${value ? "badge-success" : "badge-danger"}`}>
      {value ? trueLabel : falseLabel}
    </span>
  );
}

/** Tag shown next to a member's name when they are a super administrateur (holds `*`). */
export function SuperadminBadge() {
  return (
    <span className="badge badge-superadmin" title="Super administrateur — accès total">
      Superadmin
    </span>
  );
}
