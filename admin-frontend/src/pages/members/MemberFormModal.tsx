import { useState } from "react";
import type { FormEvent } from "react";
import { Modal } from "../../components/Modal";
import { ErrorBanner } from "../../components/ErrorBanner";
import type { AccountType, MemberDetail, MemberStatus } from "../../types/api";

interface MemberFormValues {
  google_sub: string;
  email: string;
  first_name: string;
  last_name: string;
  status: MemberStatus;
  account_type: AccountType;
}

interface MemberFormModalProps {
  mode: "create" | "edit";
  initial?: MemberDetail;
  /** Default account type for a new member (drives which tab opened the modal). */
  defaultAccountType?: AccountType;
  busy: boolean;
  error: unknown;
  onSubmit: (values: MemberFormValues) => void;
  onClose: () => void;
}

const STATUS_OPTIONS: MemberStatus[] = ["active", "alumni", "disabled", "pending"];
const ACCOUNT_TYPE_OPTIONS: Array<{ value: AccountType; label: string }> = [
  { value: "person", label: "Personne" },
  { value: "functional", label: "Compte fonctionnel" },
];

export function MemberFormModal({
  mode,
  initial,
  defaultAccountType,
  busy,
  error,
  onSubmit,
  onClose,
}: MemberFormModalProps) {
  const [googleSub, setGoogleSub] = useState(initial?.google_sub ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [firstName, setFirstName] = useState(initial?.first_name ?? "");
  const [lastName, setLastName] = useState(initial?.last_name ?? "");
  const [status, setStatus] = useState<MemberStatus>(initial?.status ?? "pending");
  const [accountType, setAccountType] = useState<AccountType>(
    initial?.account_type ?? defaultAccountType ?? "person",
  );

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({
      google_sub: googleSub,
      email,
      first_name: firstName,
      last_name: lastName,
      status,
      account_type: accountType,
    });
  }

  return (
    <Modal
      title={mode === "create" ? "Ajouter un membre" : "Modifier le membre"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Annuler
          </button>
          <button type="submit" form="member-form" className="btn btn-primary" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </button>
        </>
      }
    >
      <form id="member-form" onSubmit={handleSubmit}>
        <ErrorBanner error={error} />
        {mode === "create" ? (
          <div className="field">
            <label htmlFor="google_sub">Google sub</label>
            <input
              id="google_sub"
              value={googleSub}
              onChange={(e) => setGoogleSub(e.target.value)}
              required
            />
            <p className="help-text">Identifiant Google stable (`sub`), fourni par le membre.</p>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="email">E-mail</label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="first_name">Prénom</label>
            <input
              id="first_name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="last_name">Nom</label>
            <input
              id="last_name"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              required
            />
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="account_type">Type de compte</label>
            <select
              id="account_type"
              value={accountType}
              onChange={(e) => setAccountType(e.target.value as AccountType)}
            >
              {ACCOUNT_TYPE_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <p className="help-text">
              Un compte fonctionnel (ex. responsable.dsi@) n'a ni mandat ni bulletin d'adhésion.
            </p>
          </div>
          <div className="field">
            <label htmlFor="status">Statut</label>
            <select id="status" value={status} onChange={(e) => setStatus(e.target.value as MemberStatus)}>
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
        </div>
      </form>
    </Modal>
  );
}
