import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  Badge,
  Card,
  CardContent,
  ConfirmDialog,
  DetailHeader,
  EmptyState,
  ErrorBanner,
  FormField,
  PageContainer,
  SaveBar,
  SectionCard,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SkeletonPage,
  Textarea,
} from "@etic-insa/ui";

import { meApi } from "../../api/me";
import { filesApi } from "../../api/files";
import { useAuth } from "../../auth/AuthContext";
import { AvatarEditor } from "../../components/AvatarEditor";
import { MemberStatusBadge, SuperadminBadge } from "../../components/MemberBadges";
import { PermissionGroups } from "../../components/PermissionGroups";
import { PhoneField } from "../../components/PhoneField";
import { meDisplayName, meInitials } from "../../utils/memberName";
import { ACCOUNT_TYPE_LABELS, GENDER_OPTIONS, NOTES_MAX_LENGTH } from "../../types/api";
import type { Gender } from "../../types/api";

const GENDER_ITEMS = [{ value: "", label: "—" }, ...GENDER_OPTIONS];

function HelpText({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

/**
 * "Mon profil" — the page every authenticated member can open, whatever their permissions.
 *
 * Distinct from the admin page `/members/:id`, which needs `members.read` and exposes admin
 * actions. Here a member only ever acts on themselves, through `PATCH /me` and the photo
 * endpoints. Editing requires `profile.update` (or `members.manage`, which is broader); a
 * member without it sees the page read-only.
 */
export function ProfilePage() {
  const { me, hasPermission, refresh, photoVersion, bumpPhotoVersion } = useAuth();

  // `members.manage` is strictly broader than `profile.update`, and the backend accepts
  // either on one's own record — mirror that here so the UI never hides an allowed action.
  const canEdit =
    hasPermission("eticmembers.profile.update") || hasPermission("eticmembers.members.manage");

  const [gender, setGender] = useState<Gender | "">("");
  const [phone, setPhone] = useState("");
  // Faux pour un numéro tapé incomplet : l'enregistrement attend qu'il soit corrigé.
  const [phoneValid, setPhoneValid] = useState(true);
  const [notes, setNotes] = useState("");
  const [confirmDeletePhoto, setConfirmDeletePhoto] = useState(false);

  // Seed the form once `me` has loaded (and re-seed if it changes underneath us).
  useEffect(() => {
    setPhone(me?.profile?.phone ?? "");
    setPhoneValid(true);
  }, [me?.profile?.phone]);

  useEffect(() => {
    setGender(me?.profile?.gender ?? "");
  }, [me?.profile?.gender]);

  useEffect(() => {
    setNotes(me?.profile?.notes ?? "");
  }, [me?.profile?.notes]);

  const saveProfile = useMutation({
    mutationFn: () => meApi.update({ gender: gender || null, phone: phone.trim() || null }),
    onSuccess: refresh,
  });

  // Notes get their own save: the field is common to both account types, so it lives outside
  // the person-only "Informations personnelles" card (hidden for a functional account).
  const saveNotes = useMutation({
    mutationFn: () => meApi.update({ notes: notes.trim() || null }),
    onSuccess: refresh,
  });
  // Une saisie après un enregistrement efface « Enregistré », même si elle revient aux valeurs
  // enregistrées.
  const forgetSaved = (mutation: { isSuccess: boolean; reset: () => void }) => {
    if (mutation.isSuccess) mutation.reset();
  };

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

  if (!me)
    return (
      <PageContainer largeur="lg">
        <SkeletonPage />
      </PageContainer>
    );

  const isFunctional = me.account_type === "functional";
  // Absent without `eticmembers.profile.read`: the server does not send these fields at all,
  // so there is nothing to display or edit — only the rights sections stay meaningful.
  const profile = me.profile;
  const dirty = (profile?.phone ?? "") !== phone.trim() || (profile?.gender ?? "") !== gender;
  const notesDirty = (profile?.notes ?? "") !== notes.trim();

  return (
    <PageContainer largeur="lg">
      <DetailHeader
        titre={meDisplayName(me)}
        badges={me.is_superadmin ? <SuperadminBadge /> : null}
      />

      <Card>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center gap-4">
            <AvatarEditor
              src={me.profile?.profile_picture_url ? `/members/${me.member_id}/photo` : null}
              initials={meInitials(me)}
              refreshKey={photoVersion}
              canEdit={canEdit}
              uploading={uploadPhoto.isPending}
              deleting={deletePhoto.isPending}
              onSelect={(file) => uploadPhoto.mutate(file)}
              onDelete={() => setConfirmDeletePhoto(true)}
              editLabel="Modifier ma photo de profil"
              deleteLabel="Supprimer ma photo de profil"
            />
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex flex-wrap gap-1.5">
                <MemberStatusBadge status={me.status} />
              </div>
              <p className="text-sm break-words text-muted-foreground">
                {me.email} · {ACCOUNT_TYPE_LABELS[me.account_type]}
              </p>
              {isFunctional ? <p className="text-sm">Rôle : {profile?.role || "—"}</p> : null}
            </div>
          </div>
          <ErrorBanner erreur={uploadPhoto.error} />
        </CardContent>
      </Card>

      <SectionCard titre="Informations personnelles">
        {!profile ? (
          <EmptyState
            className="border-0"
            titre="Informations personnelles non consultables"
            description="Votre compte n'a pas la permission de les afficher."
          />
        ) : isFunctional ? (
          <EmptyState
            className="border-0"
            titre="Un compte fonctionnel n'a pas d'informations personnelles."
          />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
              <Select<Gender | "">
                items={GENDER_ITEMS}
                value={gender}
                disabled={!canEdit || saveProfile.isPending}
                onValueChange={(value) => {
                  setGender(value ?? "");
                  forgetSaved(saveProfile);
                }}
              >
                <FormField libelle="Civilité" id="profile-gender">
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                </FormField>
                <SelectContent>
                  {GENDER_ITEMS.map((g) => (
                    <SelectItem key={g.value} value={g.value}>
                      {g.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <PhoneField
                id="profile-phone"
                value={phone}
                disabled={!canEdit || saveProfile.isPending}
                placeholder={canEdit ? undefined : "Non renseigné"}
                onChange={(value, valid) => {
                  setPhone(value);
                  setPhoneValid(valid);
                  forgetSaved(saveProfile);
                }}
              />
            </div>
            {canEdit ? (
              // Un numéro incomplet n'est pas enregistré : le champ dit pourquoi.
              <SaveBar
                enCours={saveProfile.isPending}
                desactive={!dirty || !phoneValid}
                enregistre={saveProfile.isSuccess && !dirty}
                onEnregistrer={() => saveProfile.mutate()}
              />
            ) : (
              <HelpText>Vous n'avez pas la permission de modifier votre profil.</HelpText>
            )}
            <ErrorBanner erreur={saveProfile.error} />
          </div>
        )}
      </SectionCard>

      {/* Hidden when empty — but kept visible for a member who can edit, so they still have a
          way to add one (the section is the only place to write it). Hidden outright when the
          profile is unreadable: there is no note to show and nothing to pre-fill an edit with. */}
      {profile && (profile.notes || canEdit) ? (
        <SectionCard titre="Notes">
          {canEdit ? (
            <div className="flex flex-col gap-4">
              <FormField
                // Le titre de la carte le dit déjà à l'écran ; le libellé reste pour le champ.
                libelle={<span className="sr-only">Notes</span>}
                id="profile-notes"
                description={`Informations diverses. ${notes.length}/${NOTES_MAX_LENGTH} caractères.`}
              >
                <Textarea
                  rows={4}
                  value={notes}
                  maxLength={NOTES_MAX_LENGTH}
                  disabled={saveNotes.isPending}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    forgetSaved(saveNotes);
                  }}
                />
              </FormField>
              <SaveBar
                enCours={saveNotes.isPending}
                desactive={!notesDirty}
                enregistre={saveNotes.isSuccess && !notesDirty}
                onEnregistrer={() => saveNotes.mutate()}
              />
              <ErrorBanner erreur={saveNotes.error} />
            </div>
          ) : (
            <p className="text-sm whitespace-pre-wrap">{profile.notes}</p>
          )}
        </SectionCard>
      ) : null}

      <SectionCard titre="Groupes">
        {me.groups.length === 0 ? (
          <HelpText>Aucun groupe.</HelpText>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label="Mes groupes">
            {me.groups.map((code) => (
              <li key={code}>
                <Badge variant="secondary">{code}</Badge>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard titre="Permissions effectives">
        <div className="flex flex-col gap-4">
          <PermissionGroups permissions={me.permissions} />
          <HelpText>
            Vos groupes et permissions sont gérés par les administrateurs de l'association. Le
            bulletin d'adhésion, document administratif, n'est pas modifiable ici.
          </HelpText>
        </div>
      </SectionCard>

      <ConfirmDialog
        ouvert={confirmDeletePhoto}
        onOuvertChange={(ouvert) => {
          setConfirmDeletePhoto(ouvert);
          if (!ouvert) deletePhoto.reset();
        }}
        titre="Supprimer la photo"
        description="Supprimer votre photo de profil ? Vos initiales seront affichées à la place."
        onConfirmer={() => deletePhoto.mutateAsync()}
      />
    </PageContainer>
  );
}
