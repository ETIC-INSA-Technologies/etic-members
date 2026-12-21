import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  DatePicker,
  ErrorBanner,
  FormDialog,
  FormField,
  Input,
  NO_AUTOFILL,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  ecrireDateIso,
  lireDateIso,
} from "@etic-insa/ui";

import { meApi } from "../api/me";
import { filesApi } from "../api/files";
import { useAuth } from "../auth/AuthContext";
import { AvatarEditor } from "./AvatarEditor";
import { PHONE_INVALID_MESSAGE, PhoneField } from "./PhoneField";
import { dismissProfilePrompt } from "../utils/profileCompletion";
import { meInitials } from "../utils/memberName";
import { GENDER_OPTIONS } from "../types/api";
import type { Gender, MeUpdateRequest } from "../types/api";
import type { SsoProfileAccount } from "../hooks/useSsoProfileAccount";

interface ProfileCompletionDialogProps {
  /** Another account than the active one (an application is opening with it): the dialog reads
   * and saves that account, with its own token, and the active one is left alone. */
  account?: SsoProfileAccount;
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
 * Three exits: save, ignore (« Plus tard » : asks again next login), or log out (the
 * `actionSecondaire` of `FormDialog`, set apart on the left of the footer).
 *
 * For another `account`, its address is shown and only the profile is asked: the photo (read
 * through the active session) and the logout stay with the active account.
 *
 * The required fields are checked by `FormDialog` (`required` set by `FormField`, the
 * `Select`, `PhoneInput` and `DatePicker`, which also refuses an unreadable date); an
 * incomplete phone number locks saving, as in the member form.
 */
export function ProfileCompletionDialog({ account, onContinue }: ProfileCompletionDialogProps) {
  const { me: activeMe, refresh, logout, photoVersion, bumpPhotoVersion } = useAuth();
  const me = account?.me ?? activeMe;

  const isFunctional = me?.account_type === "functional";
  const [gender, setGender] = useState<Gender | "">(me?.profile?.gender ?? "");
  const [firstName, setFirstName] = useState(me?.profile?.first_name ?? "");
  const [lastName, setLastName] = useState(me?.profile?.last_name ?? "");
  const [phone, setPhone] = useState(me?.profile?.phone ?? "");
  const [phoneValid, setPhoneValid] = useState(true);
  const [birthDate, setBirthDate] = useState<Date | undefined>(() =>
    lireDateIso(me?.profile?.birth_date),
  );
  const [role, setRole] = useState(me?.profile?.role ?? "");
  // A successful save closes the dialog too: that closing is not an « ignore ».
  const saved = useRef(false);

  const save = useMutation({
    mutationFn: () => {
      const body: MeUpdateRequest = isFunctional
        ? { role: nullify(role) }
        : {
            gender: gender || null,
            first_name: nullify(firstName),
            last_name: nullify(lastName),
            phone: nullify(phone),
            birth_date: ecrireDateIso(birthDate),
          };
      return account ? meApi.updateAs(account.token, body) : meApi.update(body);
    },
    onSuccess: async () => {
      saved.current = true;
      if (!account) await refresh();
      onContinue();
    },
  });

  // The photo is optional: it uploads on the spot (like on "Mon profil"), independently
  // of the save button, so ignoring the dialog afterwards does not lose it.
  const uploadPhoto = useMutation({
    mutationFn: (file: File) => filesApi.uploadPhoto(me!.member_id, file),
    onSuccess: async () => {
      bumpPhotoVersion();
      await refresh();
    },
  });

  const deletePhoto = useMutation({
    mutationFn: () => filesApi.deletePhoto(me!.member_id),
    onSuccess: async () => {
      bumpPhotoVersion();
      await refresh();
    },
  });

  if (!me) return null;

  return (
    <FormDialog
      titre="Complétez votre profil"
      taille="lg"
      ouvert
      onOuvertChange={(ouvert) => {
        // « Plus tard », Échap ou la croix : l'invite reviendra à la prochaine connexion.
        if (ouvert || saved.current) return;
        // Pour un autre compte, c'est l'API qui retient d'avoir demandé (`_profile_prompted`).
        if (!account) dismissProfilePrompt();
        onContinue();
      }}
      libelleAnnuler="Plus tard"
      // Se déconnecter quitte la session : rangé à gauche, loin des deux boutons qui
      // répondent à l'invite, et sans le cadre qui en faisait leur égal.
      actionSecondaire={account ? undefined : { libelle: "Se déconnecter", onChoisir: logout }}
      verrouEnvoi={!isFunctional && !phoneValid ? PHONE_INVALID_MESSAGE : undefined}
      onEnvoyer={() => save.mutateAsync()}
    >
      <ErrorBanner erreur={uploadPhoto.error ?? deletePhoto.error} />
      {account ? (
        <p>
          Compte utilisé dans l'application&#8239;: <strong>{me.email}</strong>
        </p>
      ) : null}
      {isFunctional ? (
        <>
          <p className="text-muted-foreground">
            Ce compte apparaît dans l'annuaire sous son rôle. Vous pourrez le modifier ensuite
            depuis votre profil.
          </p>
          <FormField
            libelle="Rôle"
            id="completion-role"
            obligatoire
            description="Intitulé du poste rattaché à ce compte."
          >
            <Input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="ex. Responsable DSI"
            />
          </FormField>
        </>
      ) : (
        <>
          {/* La photo est facultative : à la fin du formulaire, ce grand rond pesait plus
              lourd que les champs obligatoires qu'il suivait. En tête, à côté du mot
              d'introduction, il se lit pour ce qu'il est — une invitation, pas une étape. */}
          <div className="flex items-center gap-4">
            {account ? null : (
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
            )}
            <div className="flex flex-col gap-1.5 text-muted-foreground">
              <p>
                Ces informations alimentent l'annuaire de l'association. Vous pourrez les
                modifier ensuite depuis votre profil.
              </p>
              {account ? null : (
                <p>Photo facultative : cliquez sur l'avatar pour en ajouter une.</p>
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-[8rem_1fr_1fr]">
            <FormField libelle="Civilité" id="completion-gender" obligatoire>
              <Select<Gender>
                items={GENDER_OPTIONS}
                value={gender || null}
                onValueChange={(value) => setGender(value ?? "")}
                required
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="—" />
                </SelectTrigger>
                <SelectContent>
                  {GENDER_OPTIONS.map((g) => (
                    <SelectItem key={g.value} value={g.value}>
                      {g.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField libelle="Prénom" id="completion-first-name" obligatoire>
              <Input
                type="search"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                {...NO_AUTOFILL}
              />
            </FormField>
            <FormField libelle="Nom" id="completion-last-name" obligatoire>
              <Input
                type="search"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                {...NO_AUTOFILL}
              />
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <PhoneField
              id="completion-phone"
              value={phone}
              onChange={(value, valid) => {
                setPhone(value);
                setPhoneValid(valid);
              }}
              required
            />
            <FormField libelle="Date de naissance" id="completion-birth-date" obligatoire>
              <DatePicker
                valeur={birthDate}
                onValeurChange={(date) => setBirthDate(date)}
                listesMoisAnnee
              />
            </FormField>
          </div>
        </>
      )}
    </FormDialog>
  );
}
