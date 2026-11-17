import { useState } from "react";
import {
  DatePicker,
  Disclosure,
  Field,
  FieldDescription,
  FormDialog,
  FormField,
  FormSection,
  Input,
  NO_AUTOFILL,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  ecrireDateIso,
  lireDateIso,
} from "@etic-insa/ui";
import { PHONE_INVALID_MESSAGE, PhoneField } from "../../components/PhoneField";
import { EMAIL_INVALID_MESSAGE, isValidEmail } from "../../utils/email";
import { sameText } from "../../utils/formDirty";
import { selfLock } from "../../utils/ownAccount";
import { MemberStatusSelectContent } from "../../components/MemberStatusSelectContent";
import {
  ACCOUNT_TYPE_OPTIONS,
  GENDER_OPTIONS,
  MEMBER_STATUS_OPTIONS,
  NOTES_MAX_LENGTH,
} from "../../types/api";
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
  /** Editing one's own record: « Désactivé » is not offered (the server refuses it). */
  ownAccount?: boolean;
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champs figés et fermeture
   * impossible pendant l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il
   * aboutit.
   */
  onSubmit: (values: MemberFormValues) => Promise<unknown>;
  onClose: () => void;
}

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

/** Création et modification d'un membre, dans le `FormDialog` d'@etic-insa/ui. */
export function MemberFormModal({
  mode,
  initial,
  defaultAccountType,
  ownAccount = false,
  onSubmit,
  onClose,
}: MemberFormModalProps) {
  const [email, setEmail] = useState(initial?.email ?? "");
  // Comme le téléphone, l'erreur de forme attend qu'on quitte le champ : pendant la frappe,
  // toute adresse est incomplète.
  const [emailLeft, setEmailLeft] = useState(false);
  const emailInvalid = email !== "" && !isValidEmail(email);
  // "" = pas de civilité renseignée. C'est un état valide : le champ est facultatif (voir la
  // liste plus bas) et la valeur vide est envoyée comme `null`.
  const [gender, setGender] = useState<Gender | "">(initial?.gender ?? "");
  const [firstName, setFirstName] = useState(initial?.first_name ?? "");
  const [lastName, setLastName] = useState(initial?.last_name ?? "");
  // Track hand edits so the e-mail auto-fill never overwrites a name typed by the user.
  const [firstNameTouched, setFirstNameTouched] = useState(false);
  const [lastNameTouched, setLastNameTouched] = useState(false);
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [phoneValid, setPhoneValid] = useState(true);
  const [birthDate, setBirthDate] = useState<Date | undefined>(() =>
    lireDateIso(initial?.birth_date),
  );
  const [birthDateInvalid, setBirthDateInvalid] = useState(false);
  const [role, setRole] = useState(initial?.role ?? "");
  const [status, setStatus] = useState<MemberStatus>(initial?.status ?? "active");
  const [accountType, setAccountType] = useState<AccountType>(
    initial?.account_type ?? defaultAccountType ?? "person",
  );
  const [hubspotId, setHubspotId] = useState(initial?.hubspot_id ?? "");
  const [slackId, setSlackId] = useState(initial?.slack_id ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");

  const isFunctional = accountType === "functional";

  // La saisie diffère-t-elle de l'état initial ? Comparée comme à l'envoi (rognée, vide ≡
  // absent) : revenir à la valeur d'origine rend le formulaire intact. Le préremplissage du
  // prénom et du nom par l'e-mail compte, comme toute saisie.
  const modifie =
    !sameText(email, initial?.email) ||
    gender !== (initial?.gender ?? "") ||
    !sameText(firstName, initial?.first_name) ||
    !sameText(lastName, initial?.last_name) ||
    !sameText(phone, initial?.phone) ||
    // Une date tapée mais illisible n'a pas de valeur : c'est quand même une saisie.
    birthDateInvalid ||
    !sameText(ecrireDateIso(birthDate), initial?.birth_date) ||
    !sameText(role, initial?.role) ||
    status !== (initial?.status ?? "active") ||
    accountType !== (initial?.account_type ?? defaultAccountType ?? "person") ||
    !sameText(hubspotId, initial?.hubspot_id) ||
    !sameText(slackId, initial?.slack_id) ||
    !sameText(notes, initial?.notes);

  // Une adresse mal formée, un numéro incomplet ou une date illisible bloquent l'envoi (le
  // bouton dit pourquoi), même repliés à la création. Un compte fonctionnel n'envoie ni
  // numéro ni date.
  const lock = emailInvalid
    ? EMAIL_INVALID_MESSAGE
    : isFunctional
      ? undefined
      : !phoneValid
      ? PHONE_INVALID_MESSAGE
      : birthDateInvalid
        ? "Date de naissance invalide."
        : undefined;

  /** Fill first/last name from the e-mail, but only fields the user hasn't touched. */
  function handleEmailChange(raw: string) {
    const value = withEticDomain(raw);
    setEmail(value);
    setEmailLeft(false);
    const parsed = namesFromEmail(value);
    if (!parsed) return;
    if (!firstNameTouched) setFirstName(parsed.firstName);
    if (!lastNameTouched) setLastName(parsed.lastName);
  }

  function handleSubmit() {
    // Send only the fields that belong to the chosen type; the backend also nulls the rest,
    // which is what lets a conversion succeed without filling the other type's fields.
    return onSubmit({
      email,
      status,
      account_type: accountType,
      gender: isFunctional ? null : gender || null,
      first_name: isFunctional ? null : nullify(firstName),
      last_name: isFunctional ? null : nullify(lastName),
      phone: isFunctional ? null : nullify(phone),
      birth_date: isFunctional ? null : ecrireDateIso(birthDate),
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
          <FormSection titre="Contact">
            <div className="grid gap-4 sm:grid-cols-2">
              <PhoneField
                id="phone"
                value={phone}
                onChange={(value, valid) => {
                  setPhone(value);
                  setPhoneValid(valid);
                }}
              />
              <FormField libelle="Date de naissance" id="birth_date">
                <DatePicker
                  valeur={birthDate}
                  onValeurChange={(date, { invalide }) => {
                    setBirthDate(date);
                    setBirthDateInvalid(invalide);
                  }}
                  listesMoisAnnee
                  effacable
                />
              </FormField>
            </div>
          </FormSection>

          <FormSection titre="Intégrations">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField libelle="Identifiant HubSpot" id="hubspot_id">
                <Input
                  type="search"
                  inputMode="numeric"
                  value={hubspotId}
                  onChange={(e) => setHubspotId(e.target.value)}
                  placeholder="ex. 83871199"
                  {...NO_AUTOFILL}
                />
              </FormField>
              <FormField libelle="Identifiant Slack" id="slack_id">
                <Input
                  type="search"
                  value={slackId}
                  onChange={(e) => setSlackId(e.target.value)}
                  placeholder="ex. U09BG3TKT32"
                  {...NO_AUTOFILL}
                />
              </FormField>
            </div>
          </FormSection>
        </>
      ) : null}

      {/* Une section, titrée comme Contact et Intégrations ; un libellé « Notes » de plus
          sous ce titre ferait doublon : la zone porte le nom par `aria-label`. */}
      <FormSection titre="Notes">
        <Field>
          <Textarea
            id="notes"
            aria-label="Notes"
            aria-describedby="notes-description"
            rows={4}
            value={notes}
            maxLength={NOTES_MAX_LENGTH}
            onChange={(e) => setNotes(e.target.value)}
          />
          <FieldDescription id="notes-description">
            {`Informations diverses sur ce compte. ${notes.length}/${NOTES_MAX_LENGTH} caractères.`}
          </FieldDescription>
        </Field>
      </FormSection>
    </>
  );

  return (
    <FormDialog
      titre={mode === "create" ? "Ajouter un membre" : "Modifier le membre"}
      taille="lg"
      modifie={modifie}
      ouvert
      onOuvertChange={(open) => {
        if (!open) onClose();
      }}
      onEnvoyer={handleSubmit}
      verrouEnvoi={lock}
      description={
        mode === "create"
          ? "La personne est ajoutée par son adresse e-mail. Son compte Google est lié automatiquement à sa première connexion."
          : undefined
      }
    >
      <>
        <FormSection titre="Identité">
          <FormField
            libelle="E-mail"
            id="email"
            obligatoire
            erreur={emailInvalid && emailLeft ? EMAIL_INVALID_MESSAGE : undefined}
          >
            <Input
              type="search"
              inputMode="email"
              value={email}
              onChange={(e) => handleEmailChange(e.target.value)}
              onBlur={() => setEmailLeft(true)}
              {...NO_AUTOFILL}
            />
          </FormField>
          {/* Autant de colonnes que de champs (le statut n'existe qu'en modification, la
              civilité que pour une personne), à deux au plus près : alignées sur Prénom / Nom
              en dessous, sans colonne vide à droite. */}
          <div
            className={
              mode === "edit" && !isFunctional
                ? "grid gap-4 sm:grid-cols-3"
                : "grid gap-4 sm:grid-cols-2"
            }
          >
            <Select<AccountType>
              items={ACCOUNT_TYPE_OPTIONS}
              value={accountType}
              onValueChange={(value) => value && setAccountType(value)}
            >
              <FormField libelle="Type de compte" id="account_type">
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
              </FormField>
              <SelectContent>
                {ACCOUNT_TYPE_OPTIONS.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {mode === "edit" ? (
              <Select<MemberStatus>
                items={MEMBER_STATUS_OPTIONS}
                value={status}
                onValueChange={(value) => value && setStatus(value)}
              >
                <FormField libelle="Statut" id="status">
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                </FormField>
                <MemberStatusSelectContent verrouDesactive={selfLock("disable", ownAccount)} />
              </Select>
            ) : null}
            {/* La civilité n'a de sens que pour une personne : un compte fonctionnel n'en a pas.
                Elle n'est pas obligatoire ici : elle peut manquer à la création — un fichier de
                recrutement ne la porte pas toujours, et l'import l'accepte vide — puis être
                réclamée à l'intéressé à sa première connexion (complétion de profil). L'exiger
                ici et pas là faisait diverger les deux façons de créer un membre. */}
            {isFunctional ? null : (
              <Select<Gender | "">
                items={[{ value: "", label: "—" }, ...GENDER_OPTIONS]}
                value={gender}
                onValueChange={(value) => setGender(value ?? "")}
              >
                <FormField libelle="Civilité" id="gender">
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                </FormField>
                <SelectContent>
                  <SelectItem value="">—</SelectItem>
                  {GENDER_OPTIONS.map((g) => (
                    <SelectItem key={g.value} value={g.value}>
                      {g.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {isFunctional ? (
            <FormField libelle="Rôle" id="role" description="Intitulé du poste rattaché à ce compte.">
              <Input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="ex. Responsable DSI"
              />
            </FormField>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField libelle="Prénom" id="first_name">
                <Input
                  type="search"
                  value={firstName}
                  onChange={(e) => {
                    setFirstNameTouched(true);
                    setFirstName(e.target.value);
                  }}
                  {...NO_AUTOFILL}
                />
              </FormField>
              <FormField libelle="Nom" id="last_name">
                <Input
                  type="search"
                  value={lastName}
                  onChange={(e) => {
                    setLastNameTouched(true);
                    setLastName(e.target.value);
                  }}
                  {...NO_AUTOFILL}
                />
              </FormField>
            </div>
          )}
        </FormSection>

        {mode === "create" ? (
          // À la création, seul l'e-mail compte (le reste se complète plus tard, et la personne
          // est invitée à compléter son profil à sa première connexion) : le formulaire ne
          // montre que l'identité, les autres sections restent à un clic.
          <Disclosure
            titre={
              isFunctional ? "Ajouter une note" : "Plus de champs : contact, intégrations, notes"
            }
            classNameContenu="gap-4 pt-4"
          >
            {optionalSections}
          </Disclosure>
        ) : (
          optionalSections
        )}
      </>
    </FormDialog>
  );
}
