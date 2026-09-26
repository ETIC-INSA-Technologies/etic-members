import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";

import { meApi } from "../api/me";
import { filesApi } from "../api/files";
import { useAuth } from "../auth/AuthContext";
import { AvatarEditor } from "./AvatarEditor";
import { Button } from "./Button";
import { ErrorBanner } from "./ErrorBanner";
import { Field } from "./Field";
import { Modal } from "./Modal";
import { PhoneField } from "./PhoneField";
import { NO_AUTOFILL } from "../utils/noAutofill";
import { dismissProfilePrompt } from "../utils/profileCompletion";
import { meInitials } from "../utils/memberName";
import { GENDER_OPTIONS } from "../types/api";
import type { Gender } from "../types/api";

interface ProfileCompletionDialogProps {
  /** Called once the prompt is resolved (profile saved or ignored) — not on logout. */
  onContinue: () => void;
}

/** Empty string -> null, so we never send "" (which fails backend validation). */
function nullify(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Opens at login when required profile information is missing (see
 * `utils/profileCompletion.ts`), on the admin UI and on a satellite SSO login alike (the API
 * holds the SSO round-trip on `/profile?resume=…` until the prompt is answered, see Layout).
 * All expected fields are shown (not only the missing ones): a person fills name, phone
 * and birth date — plus an optional profile photo; a functional account fills its role.
 * Three exits: save, ignore (asks again next login), or log out.
 */
export function ProfileCompletionDialog({ onContinue }: ProfileCompletionDialogProps) {
  const { me, refresh, logout } = useAuth();

  const isFunctional = me?.account_type === "functional";
  const [gender, setGender] = useState<Gender | "">(me?.profile?.gender ?? "");
  const [firstName, setFirstName] = useState(me?.profile?.first_name ?? "");
  const [lastName, setLastName] = useState(me?.profile?.last_name ?? "");
  const [phone, setPhone] = useState(me?.profile?.phone ?? "");
  const [birthDate, setBirthDate] = useState(me?.profile?.birth_date ?? "");
  const [role, setRole] = useState(me?.profile?.role ?? "");

  // The photo URL is stable, so bump this to force the avatar to re-fetch after an upload.
  const [photoVersion, setPhotoVersion] = useState(0);

  const save = useMutation({
    mutationFn: () =>
      meApi.update(
        isFunctional
          ? { role: nullify(role) }
          : {
              gender: gender || null,
              first_name: nullify(firstName),
              last_name: nullify(lastName),
              phone: nullify(phone),
              birth_date: nullify(birthDate),
            },
      ),
    onSuccess: async () => {
      await refresh();
      onContinue();
    },
  });

  // The photo is optional: it uploads on the spot (like on "Mon profil"), independently
  // of the save button, so ignoring the dialog afterwards does not lose it.
  const uploadPhoto = useMutation({
    mutationFn: (file: File) => filesApi.uploadPhoto(me!.member_id, file),
    onSuccess: async () => {
      setPhotoVersion((v) => v + 1);
      await refresh();
    },
  });

  const deletePhoto = useMutation({
    mutationFn: () => filesApi.deletePhoto(me!.member_id),
    onSuccess: async () => {
      setPhotoVersion((v) => v + 1);
      await refresh();
    },
  });

  if (!me) return null;

  const busy = save.isPending;

  function handleIgnore() {
    if (busy) return;
    dismissProfilePrompt();
    onContinue();
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  return (
    <Modal
      title="Complétez votre profil"
      onClose={handleIgnore}
      footer={
        <>
          {/* Se déconnecter quitte la session : rangé à gauche, loin des deux boutons qui
              répondent à l'invite, et sans le cadre qui en faisait leur égal. */}
          <Button variant="ghost" onClick={logout} disabled={busy}>
            Se déconnecter
          </Button>
          <span className="spacer" />
          <Button onClick={handleIgnore} disabled={busy}>
            Plus tard
          </Button>
          <Button type="submit" form="profile-completion-form" variant="primary" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </Button>
        </>
      }
    >
      <form id="profile-completion-form" onSubmit={handleSubmit}>
        <ErrorBanner error={save.error ?? uploadPhoto.error ?? deletePhoto.error} />
        {isFunctional ? (
          <p className="help-text completion-lede">
            Ce compte apparaît dans l'annuaire sous son rôle. Vous pourrez le modifier ensuite
            depuis votre profil.
          </p>
        ) : null}
        {isFunctional ? (
          <Field label="Rôle" htmlFor="completion-role" required help="Intitulé du poste rattaché à ce compte.">
            <input
              id="completion-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="ex. Responsable DSI"
              required
            />
          </Field>
        ) : (
          <>
            {/* La photo est facultative : à la fin du formulaire, ce grand rond pesait plus
                lourd que les champs obligatoires qu'il suivait. En tête, à côté du mot
                d'introduction, il se lit pour ce qu'il est — une invitation, pas une étape. */}
            <div className="completion-head">
              <AvatarEditor
                src={me.profile?.profile_picture_url ? `/members/${me.member_id}/photo` : null}
                initials={meInitials(me)}
                refreshKey={photoVersion}
                canEdit
                uploading={uploadPhoto.isPending}
                deleting={deletePhoto.isPending}
                onSelect={(file) => uploadPhoto.mutate(file)}
                onDelete={() => deletePhoto.mutate()}
                editLabel="Ajouter ma photo de profil"
                deleteLabel="Supprimer ma photo de profil"
              />
              <div>
                <p className="help-text">
                  Ces informations alimentent l'annuaire de l'association. Vous pourrez les
                  modifier ensuite depuis votre profil.
                </p>
                <p className="help-text">Photo facultative : cliquez sur l'avatar pour en ajouter une.</p>
              </div>
            </div>

            <div className="field-row">
              <Field label="Civilité" htmlFor="completion-gender" required className="field-narrow">
                <select
                  id="completion-gender"
                  value={gender}
                  onChange={(e) => setGender(e.target.value as Gender | "")}
                  required
                >
                  <option value="">—</option>
                  {GENDER_OPTIONS.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Prénom" htmlFor="completion-first-name" required>
                <input
                  id="completion-first-name"
                  type="search"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  required
                  {...NO_AUTOFILL}
                />
              </Field>
              <Field label="Nom" htmlFor="completion-last-name" required>
                <input
                  id="completion-last-name"
                  type="search"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  required
                  {...NO_AUTOFILL}
                />
              </Field>
            </div>
            <div className="field-row">
              <PhoneField id="completion-phone" value={phone} onChange={setPhone} required />
              <Field label="Date de naissance" htmlFor="completion-birth-date" required>
                <input
                  id="completion-birth-date"
                  type="date"
                  className={birthDate ? undefined : "date-empty"}
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                  required
                />
              </Field>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
