import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { meApi } from "../../api/me";
import { filesApi } from "../../api/files";
import { useAuth } from "../../auth/AuthContext";
import { Avatar } from "../../components/Avatar";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Field } from "../../components/Field";
import { Loading } from "../../components/Loading";
import { PageHeader } from "../../components/PageHeader";
import { AccountTypeBadge, StatusBadge } from "../../components/StatusBadge";
import { memberDisplayName, memberInitials } from "../../utils/memberName";

/**
 * "Mon profil" — the page every authenticated member can open, whatever their permissions.
 *
 * Distinct from the admin page `/members/:id`, which needs `members.read` and exposes admin
 * actions. Here a member only ever acts on themselves, through `PATCH /me` and the photo
 * endpoints. Editing requires `profile.update` (or `members.update`, which is broader); a
 * member without it sees the page read-only.
 */
export function ProfilePage() {
  const { me, hasPermission, refresh } = useAuth();

  // `members.update` is strictly broader than `profile.update`, and the backend accepts
  // either on one's own record — mirror that here so the UI never hides an allowed action.
  const canEdit =
    hasPermission("eticmembers.profile.update") || hasPermission("eticmembers.members.update");

  const photoInputRef = useRef<HTMLInputElement>(null);
  // The photo URL is stable, so bump this to force the avatar to re-fetch after an upload.
  const [photoVersion, setPhotoVersion] = useState(0);
  const [phone, setPhone] = useState("");
  const [saved, setSaved] = useState(false);

  // Seed the form once `me` has loaded (and re-seed if it changes underneath us).
  useEffect(() => {
    setPhone(me?.phone ?? "");
  }, [me?.phone]);

  const savePhone = useMutation({
    mutationFn: () => meApi.update({ phone: phone.trim() || null }),
    onSuccess: async () => {
      setSaved(true);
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
      setPhotoVersion((v) => v + 1);
      await refresh();
    },
  });

  if (!me) return <Loading />;

  const isPerson = me.account_type === "person";
  const phoneDirty = (me.phone ?? "") !== phone.trim();
  const mutationError = savePhone.error ?? uploadPhoto.error ?? deletePhoto.error;

  return (
    <div className="stack-gap">
      <PageHeader title="Mon profil" subtitle="Les informations de votre compte ETIC." />

      {mutationError ? <ErrorBanner error={mutationError} /> : null}

      <div className="card">
        <div className="card-body">
          <div className="profile-header">
            {canEdit ? (
              <div className="avatar-wrap">
                <button
                  type="button"
                  className="avatar-edit"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={uploadPhoto.isPending}
                  title="Modifier ma photo de profil"
                  aria-label="Modifier ma photo de profil"
                >
                  <Avatar
                    src={me.profile_picture_url ? `/members/${me.member_id}/photo` : null}
                    initials={memberInitials(me)}
                    refreshKey={photoVersion}
                  />
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) uploadPhoto.mutate(file);
                      e.target.value = "";
                    }}
                  />
                </button>
                {me.profile_picture_url ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => deletePhoto.mutate()}
                    disabled={deletePhoto.isPending}
                  >
                    Supprimer la photo
                  </Button>
                ) : null}
              </div>
            ) : (
              <Avatar
                src={me.profile_picture_url ? `/members/${me.member_id}/photo` : null}
                initials={memberInitials(me)}
                refreshKey={photoVersion}
              />
            )}
            <div>
              <div className="inline-badges" style={{ marginBottom: 4 }}>
                <AccountTypeBadge accountType={me.account_type} />
                <StatusBadge status={me.status} />
                {me.is_superadmin ? <Badge variant="danger">super administrateur</Badge> : null}
              </div>
              <h2 className="section-title" style={{ margin: 0 }}>
                {memberDisplayName(me)}
              </h2>
              <div className="text-muted">{me.email}</div>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <h3 className="section-title">Coordonnées</h3>
          {!isPerson ? (
            <div className="empty-state">
              Un compte fonctionnel n'a pas de coordonnées personnelles.
            </div>
          ) : (
            <>
              <Field label="Téléphone" htmlFor="profile-phone" help="Format français ou international (ex. 06 12 34 56 78).">
                <input
                  id="profile-phone"
                  type="tel"
                  value={phone}
                  disabled={!canEdit || savePhone.isPending}
                  placeholder="Non renseigné"
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setSaved(false);
                  }}
                />
              </Field>
              {canEdit ? (
                <div className="form-actions">
                  <Button
                    variant="primary"
                    onClick={() => savePhone.mutate()}
                    disabled={!phoneDirty || savePhone.isPending}
                  >
                    {savePhone.isPending ? "Enregistrement…" : "Enregistrer"}
                  </Button>
                  {saved && !phoneDirty ? (
                    <span className="text-muted">✓ Enregistré</span>
                  ) : null}
                </div>
              ) : (
                <p className="help-text">
                  Vous n'avez pas la permission de modifier votre profil.
                </p>
              )}
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <h3 className="section-title">Mes accès</h3>
          <dl className="kv-list">
            <dt>Groupes</dt>
            <dd>{me.groups.length ? me.groups.join(", ") : "Aucun"}</dd>
            <dt>Permissions effectives</dt>
            <dd>{me.permissions.length}</dd>
          </dl>
          <p className="help-text">
            Vos groupes et permissions sont gérés par les administrateurs de l'association.
            Le bulletin d'adhésion, document administratif, n'est pas modifiable ici.
          </p>
        </div>
      </div>
    </div>
  );
}
