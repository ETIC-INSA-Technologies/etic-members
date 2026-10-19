import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { meApi } from "../../api/me";
import { filesApi } from "../../api/files";
import { useAuth } from "../../auth/AuthContext";
import { AvatarEditor } from "../../components/AvatarEditor";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Field } from "../../components/Field";
import { PermissionGroups } from "../../components/PermissionGroups";
import { PhoneField } from "../../components/PhoneField";
import { SectionCard } from "../../components/SectionCard";
import { StatusBadge, SuperadminBadge } from "../../components/StatusBadge";
import { DetailHeader } from "../../components/DetailHeader";
import { EmptyState } from "../../components/EmptyState";
import { meDisplayName, meInitials } from "../../utils/memberName";
import { ACCOUNT_TYPE_LABELS, GENDER_OPTIONS, NOTES_MAX_LENGTH } from "../../types/api";
import type { Gender } from "../../types/api";
import { CheckIcon } from "../../components/Icons";
import { SkeletonPage } from "../../components/Skeleton";

/**
 * "Mon profil" — the page every authenticated member can open, whatever their permissions.
 *
 * Distinct from the admin page `/members/:id`, which needs `members.read` and exposes admin
 * actions. Here a member only ever acts on themselves, through `PATCH /me` and the photo
 * endpoints. Editing requires `profile.update` (or `members.manage`, which is broader); a
 * member without it sees the page read-only.
 */
export function ProfilePage() {
  const { me, hasPermission, refresh } = useAuth();

  // `members.manage` is strictly broader than `profile.update`, and the backend accepts
  // either on one's own record — mirror that here so the UI never hides an allowed action.
  const canEdit =
    hasPermission("eticmembers.profile.update") || hasPermission("eticmembers.members.manage");

  // The photo URL is stable, so bump this to force the avatar to re-fetch after an upload.
  const [photoVersion, setPhotoVersion] = useState(0);
  const [gender, setGender] = useState<Gender | "">("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [saved, setSaved] = useState(false);
  const [notesSaved, setNotesSaved] = useState(false);
  const [confirmDeletePhoto, setConfirmDeletePhoto] = useState(false);

  // Seed the form once `me` has loaded (and re-seed if it changes underneath us).
  useEffect(() => {
    setPhone(me?.profile?.phone ?? "");
  }, [me?.profile?.phone]);

  useEffect(() => {
    setGender(me?.profile?.gender ?? "");
  }, [me?.profile?.gender]);

  useEffect(() => {
    setNotes(me?.profile?.notes ?? "");
  }, [me?.profile?.notes]);

  const saveProfile = useMutation({
    mutationFn: () => meApi.update({ gender: gender || null, phone: phone.trim() || null }),
    onSuccess: async () => {
      setSaved(true);
      await refresh();
    },
  });

  // Notes get their own save: the field is common to both account types, so it lives outside
  // the person-only "Informations personnelles" card (hidden for a functional account).
  const saveNotes = useMutation({
    mutationFn: () => meApi.update({ notes: notes.trim() || null }),
    onSuccess: async () => {
      setNotesSaved(true);
      await refresh();
    },
  });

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
      setConfirmDeletePhoto(false);
      setPhotoVersion((v) => v + 1);
      await refresh();
    },
  });

  if (!me)
    return (
      <div className="page">
        <SkeletonPage />
      </div>
    );

  const isFunctional = me.account_type === "functional";
  // Absent without `eticmembers.profile.read`: the server does not send these fields at all,
  // so there is nothing to display or edit — only the rights sections stay meaningful.
  const profile = me.profile;
  const dirty = (profile?.phone ?? "") !== phone.trim() || (profile?.gender ?? "") !== gender;
  const notesDirty = (profile?.notes ?? "") !== notes.trim();

  return (
    <div className="page">
      <DetailHeader
        title={meDisplayName(me)}
        badges={me.is_superadmin ? <SuperadminBadge /> : null}
      />

      <div className="card">
        <div className="card-body">
          <div className="profile-header">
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
            <div>
              <div className="inline-badges" style={{ marginBottom: 4 }}>
                <StatusBadge status={me.status} />
              </div>
              <div className="text-muted">
                {me.email} · {ACCOUNT_TYPE_LABELS[me.account_type]}
              </div>
              {isFunctional ? (
                <div style={{ marginTop: 4 }}>Rôle : {profile?.role || "—"}</div>
              ) : null}
            </div>
          </div>

          {uploadPhoto.isError ? (
            <div style={{ marginTop: 12 }}>
              <ErrorBanner error={uploadPhoto.error} />
            </div>
          ) : null}

          {deletePhoto.isError ? (
            <div style={{ marginTop: 12 }}>
              <ErrorBanner error={deletePhoto.error} />
            </div>
          ) : null}
        </div>
      </div>

      <SectionCard title="Informations personnelles">
        {!profile ? (
          <EmptyState
            title="Informations personnelles non consultables"
            description="Votre compte n'a pas la permission de les afficher."
          />
        ) : isFunctional ? (
          <EmptyState title="Un compte fonctionnel n'a pas d'informations personnelles." />
        ) : (
          <>
            <div className="field-row">
              <Field label="Civilité" htmlFor="profile-gender">
                <select
                  id="profile-gender"
                  value={gender}
                  disabled={!canEdit || saveProfile.isPending}
                  onChange={(e) => {
                    setGender(e.target.value as Gender | "");
                    setSaved(false);
                  }}
                >
                  <option value="">—</option>
                  {GENDER_OPTIONS.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </Field>
              <PhoneField
                id="profile-phone"
                value={phone}
                disabled={!canEdit || saveProfile.isPending}
                placeholder={canEdit ? undefined : "Non renseigné"}
                onChange={(value) => {
                  setPhone(value);
                  setSaved(false);
                }}
              />
            </div>
            {canEdit ? (
              <div className="form-actions">
                <Button
                  variant="primary"
                  onClick={() => saveProfile.mutate()}
                  disabled={!dirty || saveProfile.isPending}
                >
                  {saveProfile.isPending ? "Enregistrement…" : "Enregistrer"}
                </Button>
                {saved && !dirty ? <span className="settings-saved">
                    <CheckIcon size={14} />
                    Enregistré
                  </span> : null}
              </div>
            ) : (
              <p className="help-text">Vous n'avez pas la permission de modifier votre profil.</p>
            )}
            {saveProfile.isError ? <ErrorBanner error={saveProfile.error} /> : null}
          </>
        )}
      </SectionCard>

      {/* Hidden when empty — but kept visible for a member who can edit, so they still have a
          way to add one (the section is the only place to write it). Hidden outright when the
          profile is unreadable: there is no note to show and nothing to pre-fill an edit with. */}
      {profile && (profile.notes || canEdit) ? (
        <SectionCard title="Notes">
          {canEdit ? (
            <>
              <Field
                label="Notes"
                htmlFor="profile-notes"
                help={`Informations diverses. ${notes.length}/${NOTES_MAX_LENGTH} caractères.`}
              >
                <textarea
                  id="profile-notes"
                  rows={4}
                  value={notes}
                  maxLength={NOTES_MAX_LENGTH}
                  disabled={saveNotes.isPending}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    setNotesSaved(false);
                  }}
                />
              </Field>
              <div className="form-actions">
                <Button
                  variant="primary"
                  onClick={() => saveNotes.mutate()}
                  disabled={!notesDirty || saveNotes.isPending}
                >
                  {saveNotes.isPending ? "Enregistrement…" : "Enregistrer"}
                </Button>
                {notesSaved && !notesDirty ? <span className="settings-saved">
                    <CheckIcon size={14} />
                    Enregistré
                  </span> : null}
              </div>
              {saveNotes.isError ? <ErrorBanner error={saveNotes.error} /> : null}
            </>
          ) : (
            <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{profile.notes}</p>
          )}
        </SectionCard>
      ) : null}

      <SectionCard title="Groupes">
        <div className="chip-list">
          {me.groups.map((code) => (
            <span className="chip" key={code}>
              {code}
            </span>
          ))}
          {me.groups.length === 0 ? <span className="text-muted">Aucun groupe.</span> : null}
        </div>
      </SectionCard>

      <SectionCard title="Permissions effectives">
        <PermissionGroups permissions={me.permissions} />
        <p className="help-text" style={{ marginTop: 16 }}>
          Vos groupes et permissions sont gérés par les administrateurs de l'association. Le
          bulletin d'adhésion, document administratif, n'est pas modifiable ici.
        </p>
      </SectionCard>

      {confirmDeletePhoto ? (
        <ConfirmDialog
          title="Supprimer la photo"
          message="Supprimer votre photo de profil ? Vos initiales seront affichées à la place."
          error={deletePhoto.error}
          busy={deletePhoto.isPending}
          onConfirm={() => deletePhoto.mutate()}
          onCancel={() => {
            setConfirmDeletePhoto(false);
            deletePhoto.reset();
          }}
        />
      ) : null}
    </div>
  );
}
