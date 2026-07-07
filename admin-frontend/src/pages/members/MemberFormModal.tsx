import { useState } from "react";
import type { FormEvent } from "react";
import { Modal } from "../../components/Modal";
import { ErrorBanner } from "../../components/ErrorBanner";
import { RequiredMark } from "../../components/RequiredMark";
import type { AccountType, MemberDetail, MemberStatus } from "../../types/api";

export interface MemberFormValues {
  email: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  birth_date: string | null;
  role: string | null;
  status: MemberStatus;
  account_type: AccountType;
  hubspot_id: string | null;
  slack_id: string | null;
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

const STATUS_OPTIONS: MemberStatus[] = ["active", "alumni", "disabled"];
const ACCOUNT_TYPE_OPTIONS: Array<{ value: AccountType; label: string }> = [
  { value: "person", label: "Personne" },
  { value: "functional", label: "Compte fonctionnel" },
];

/** Empty string -> null, so we never send "" (which fails backend validation). */
function nullify(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** Capitalize each word, keeping compound separators (hyphens, spaces) intact. */
function capitalizeName(value: string): string {
  return value
    .split(/([\s-]+)/)
    .map((part) => (/^[\s-]+$/.test(part) || part === "" ? part : part[0].toUpperCase() + part.slice(1)))
    .join("");
}

/**
 * Derive first/last name from an étic address (prenom.nom@etic-insa.com), just applying
 * the missing capitalization. Returns null when the local part doesn't fit that shape.
 */
function namesFromEmail(email: string): { firstName: string; lastName: string } | null {
  const local = email.trim().toLowerCase().split("@")[0];
  const [first, ...rest] = local.split(".");
  if (!first || rest.length === 0) return null;
  return {
    firstName: capitalizeName(first),
    lastName: capitalizeName(rest.join(" ")),
  };
}

export function MemberFormModal({
  mode,
  initial,
  defaultAccountType,
  busy,
  error,
  onSubmit,
  onClose,
}: MemberFormModalProps) {
  const [email, setEmail] = useState(initial?.email ?? "");
  const [firstName, setFirstName] = useState(initial?.first_name ?? "");
  const [lastName, setLastName] = useState(initial?.last_name ?? "");
  // Track hand edits so the e-mail auto-fill never overwrites a name typed by the user.
  const [firstNameTouched, setFirstNameTouched] = useState(false);
  const [lastNameTouched, setLastNameTouched] = useState(false);
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [birthDate, setBirthDate] = useState(initial?.birth_date ?? "");
  const [role, setRole] = useState(initial?.role ?? "");
  const [status, setStatus] = useState<MemberStatus>(initial?.status ?? "active");
  const [accountType, setAccountType] = useState<AccountType>(
    initial?.account_type ?? defaultAccountType ?? "person",
  );
  const [hubspotId, setHubspotId] = useState(initial?.hubspot_id ?? "");
  const [slackId, setSlackId] = useState(initial?.slack_id ?? "");

  const isFunctional = accountType === "functional";

  /** Fill first/last name from the e-mail, but only fields the user hasn't touched. */
  function handleEmailChange(value: string) {
    setEmail(value);
    const parsed = namesFromEmail(value);
    if (!parsed) return;
    if (!firstNameTouched) setFirstName(parsed.firstName);
    if (!lastNameTouched) setLastName(parsed.lastName);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    // Send only the fields that belong to the chosen type; the backend also nulls the rest,
    // which is what lets a conversion succeed without filling the other type's fields.
    onSubmit({
      email,
      status,
      account_type: accountType,
      first_name: isFunctional ? null : nullify(firstName),
      last_name: isFunctional ? null : nullify(lastName),
      phone: isFunctional ? null : nullify(phone),
      birth_date: isFunctional ? null : nullify(birthDate),
      role: isFunctional ? nullify(role) : null,
      hubspot_id: isFunctional ? null : nullify(hubspotId),
      slack_id: isFunctional ? null : nullify(slackId),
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
          <p className="help-text">
            La personne est ajoutée par son adresse e-mail. Son compte Google est lié
            automatiquement à sa première connexion. Pensez à lui attribuer ses groupes
            (ses droits) après création.
          </p>
        ) : null}
        <div className="field">
          <label htmlFor="email">E-mail<RequiredMark /></label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => handleEmailChange(e.target.value)}
            required
          />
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
          </div>
          {mode === "edit" ? (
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
          ) : null}
        </div>

        {isFunctional ? (
          <div className="field">
            <label htmlFor="role">Rôle</label>
            <input
              id="role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="ex. Responsable DSI"
            />
            <p className="help-text">Intitulé du poste rattaché à ce compte.</p>
          </div>
        ) : (
          <>
            <div className="field-row">
              <div className="field">
                <label htmlFor="first_name">Prénom</label>
                <input
                  id="first_name"
                  value={firstName}
                  onChange={(e) => {
                    setFirstNameTouched(true);
                    setFirstName(e.target.value);
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="last_name">Nom</label>
                <input
                  id="last_name"
                  value={lastName}
                  onChange={(e) => {
                    setLastNameTouched(true);
                    setLastName(e.target.value);
                  }}
                />
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="phone">Téléphone</label>
                <input
                  id="phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+33 6 12 34 56 78"
                />
              </div>
              <div className="field">
                <label htmlFor="birth_date">Date de naissance</label>
                <input
                  id="birth_date"
                  type="date"
                  className={birthDate ? undefined : "date-empty"}
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                />
              </div>
            </div>
          </>
        )}

        {!isFunctional ? (
          <div className="field-row">
            <div className="field">
              <label htmlFor="hubspot_id">Identifiant HubSpot</label>
              <input
                id="hubspot_id"
                value={hubspotId}
                onChange={(e) => setHubspotId(e.target.value)}
                placeholder="ex. 83871199"
              />
            </div>
            <div className="field">
              <label htmlFor="slack_id">Identifiant Slack</label>
              <input
                id="slack_id"
                value={slackId}
                onChange={(e) => setSlackId(e.target.value)}
                placeholder="ex. U09BG3TKT32"
              />
            </div>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
