import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { FormSection } from "../../components/FormSection";
import { Field } from "../../components/Field";
import { PhoneField } from "../../components/PhoneField";
import { NO_AUTOFILL } from "../../utils/noAutofill";
import { ChevronIcon } from "../../components/Icons";
import { GENDER_OPTIONS, MEMBER_STATUS_LABELS, NOTES_MAX_LENGTH } from "../../types/api";
import type { AccountType, Gender, MemberDetail, MemberStatus } from "../../types/api";

export interface MemberFormValues {
  email: string;
  gender: Gender | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  birth_date: string | null;
  role: string | null;
  status: MemberStatus;
  account_type: AccountType;
  hubspot_id: string | null;
  slack_id: string | null;
  notes: string | null;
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

/** Le domaine de l'association : celui de la quasi-totalité des comptes saisis ici. */
const ETIC_DOMAIN = "etic-insa.com";

/**
 * Confort de saisie : taper le « @ » d'une adresse encore sans domaine la complète en
 * `…@etic-insa.com`. Le domaine reste éditable derrière (le curseur est en fin de champ), donc
 * une adresse externe se saisit toujours — il suffit de continuer à taper par-dessus.
 *
 * Ne se déclenche que sur un « @ » final, jamais au milieu : ni un collage d'adresse complète,
 * ni une correction en amont du texte ne doivent voir un domaine s'ajouter.
 */
function withEticDomain(value: string): string {
  if (!value.endsWith("@") || value.indexOf("@") !== value.length - 1) return value;
  return value + ETIC_DOMAIN;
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
  // "" = pas de civilité renseignée. C'est un état valide : le champ est facultatif (voir le
  // <select> plus bas) et la valeur vide est envoyée comme `null`.
  const [gender, setGender] = useState<Gender | "">(initial?.gender ?? "");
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
  const [notes, setNotes] = useState(initial?.notes ?? "");

  const isFunctional = accountType === "functional";

  /** Fill first/last name from the e-mail, but only fields the user hasn't touched. */
  function handleEmailChange(raw: string) {
    const value = withEticDomain(raw);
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
      gender: isFunctional ? null : gender || null,
      first_name: isFunctional ? null : nullify(firstName),
      last_name: isFunctional ? null : nullify(lastName),
      phone: isFunctional ? null : nullify(phone),
      birth_date: isFunctional ? null : nullify(birthDate),
      role: isFunctional ? nullify(role) : null,
      hubspot_id: isFunctional ? null : nullify(hubspotId),
      slack_id: isFunctional ? null : nullify(slackId),
      // Common to both account types — never nulled out by the type toggle.
      notes: nullify(notes),
    });
  }

  const optionalSections = (
    <>
      {!isFunctional ? (
        <>
          <FormSection title="Contact">
            <div className="field-row">
              <PhoneField id="phone" value={phone} onChange={setPhone} />
              <Field label="Date de naissance" htmlFor="birth_date">
                <input
                  id="birth_date"
                  type="date"
                  className={birthDate ? undefined : "date-empty"}
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                />
              </Field>
            </div>
          </FormSection>

          <FormSection title="Intégrations">
            <div className="field-row">
              <Field
                label="Identifiant HubSpot"
                htmlFor="hubspot_id"
                help="Identifiant d'utilisateur HubSpot (numérique), pas un identifiant de contact. Unique par membre."
              >
                <input
                  id="hubspot_id"
                  type="search"
                  inputMode="numeric"
                  value={hubspotId}
                  onChange={(e) => setHubspotId(e.target.value)}
                  placeholder="ex. 83871199"
                  {...NO_AUTOFILL}
                />
              </Field>
              <Field label="Identifiant Slack" htmlFor="slack_id">
                <input
                  id="slack_id"
                  type="search"
                  value={slackId}
                  onChange={(e) => setSlackId(e.target.value)}
                  placeholder="ex. U09BG3TKT32"
                  {...NO_AUTOFILL}
                />
              </Field>
            </div>
          </FormSection>
        </>
      ) : null}

      <FormSection title="Notes">
        <Field
          label="Notes"
          htmlFor="notes"
          help={`Informations diverses sur ce compte. ${notes.length}/${NOTES_MAX_LENGTH} caractères.`}
        >
          <textarea
            id="notes"
            rows={4}
            value={notes}
            maxLength={NOTES_MAX_LENGTH}
            onChange={(e) => setNotes(e.target.value)}
          />
        </Field>
      </FormSection>
    </>
  );

  return (
    <FormModal
      title={mode === "create" ? "Ajouter un membre" : "Modifier le membre"}
      formId="member-form"
      size="lg"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      {mode === "create" ? (
        <p className="help-text" style={{ marginBottom: 16 }}>
          La personne est ajoutée par son adresse e-mail. Son compte Google est lié
          automatiquement à sa première connexion.
        </p>
      ) : null}
      <FormSection title="Identité">
        <Field label="E-mail" htmlFor="email" required>
          <input
            id="email"
            type="search"
            inputMode="email"
            value={email}
            onChange={(e) => handleEmailChange(e.target.value)}
            required
            {...NO_AUTOFILL}
          />
        </Field>
        <div className="field-row">
          <Field label="Type de compte" htmlFor="account_type">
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
          </Field>
          {mode === "edit" ? (
            <Field label="Statut" htmlFor="status">
              <select
                id="status"
                value={status}
                onChange={(e) => setStatus(e.target.value as MemberStatus)}
              >
                {STATUS_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {MEMBER_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {/* La civilité n'a de sens que pour une personne : un compte fonctionnel n'en a pas.
              Elle n'est pas obligatoire ici : elle peut manquer à la création — un fichier de
              recrutement ne la porte pas toujours, et l'import l'accepte vide — puis être
              réclamée à l'intéressé à sa première connexion (complétion de profil). L'exiger
              ici et pas là faisait diverger les deux façons de créer un membre. */}
          {isFunctional ? null : (
            <Field label="Civilité" htmlFor="gender">
              <select
                id="gender"
                value={gender}
                onChange={(e) => setGender(e.target.value as Gender | "")}
              >
                <option value="">—</option>
                {GENDER_OPTIONS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {isFunctional ? (
          <Field label="Rôle" htmlFor="role" help="Intitulé du poste rattaché à ce compte.">
            <input
              id="role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="ex. Responsable DSI"
            />
          </Field>
        ) : (
          <div className="field-row">
            <Field label="Prénom" htmlFor="first_name">
              <input
                id="first_name"
                type="search"
                value={firstName}
                onChange={(e) => {
                  setFirstNameTouched(true);
                  setFirstName(e.target.value);
                }}
                {...NO_AUTOFILL}
              />
            </Field>
            <Field label="Nom" htmlFor="last_name">
              <input
                id="last_name"
                type="search"
                value={lastName}
                onChange={(e) => {
                  setLastNameTouched(true);
                  setLastName(e.target.value);
                }}
                {...NO_AUTOFILL}
              />
            </Field>
          </div>
        )}
      </FormSection>

      {mode === "create" ? (
        // À la création, seul l'e-mail compte (le reste se complète plus tard, et la personne
        // est invitée à compléter son profil à sa première connexion) : le formulaire ne
        // montre que l'identité, les autres sections restent à un clic.
        <details className="form-more">
          <summary>
            <ChevronIcon size={14} className="form-more-chevron" />
            {isFunctional ? "Ajouter une note" : "Plus de champs : contact, intégrations, notes"}
          </summary>
          {optionalSections}
        </details>
      ) : (
        optionalSections
      )}
    </FormModal>
  );
}
