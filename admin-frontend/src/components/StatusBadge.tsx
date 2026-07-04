import type { MemberStatus } from "../types/api";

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

export function BoolBadge({ value, trueLabel, falseLabel }: { value: boolean; trueLabel: string; falseLabel: string }) {
  return (
    <span className={`badge ${value ? "badge-success" : "badge-danger"}`}>
      {value ? trueLabel : falseLabel}
    </span>
  );
}
