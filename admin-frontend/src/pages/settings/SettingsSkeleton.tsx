import { Field, FieldLabel, FieldLegend, FieldSet, SaveBar, Skeleton } from "@etic-insa/ui";
import { SkeletonInline, SkeletonLine, SkeletonZone } from "../../components/Skeletons";
import { BackupSubsection, BackupTable, RESUME_SAUVEGARDES } from "./BackupSubsection";
import { SettingsSection } from "./SettingsSection";
import type { Section } from "./SettingsPage";

/** Un champ : son vrai libellé au-dessus de sa saisie, dans le vrai `Field` de `FormField`, qui
 *  met la saisie en pleine largeur ; `champ` : sa largeur maximale, celle de la vraie. */
function SkeletonField({ libelle, champ }: { libelle: string; champ: string }) {
  return (
    <Field>
      <FieldLabel>{libelle}</FieldLabel>
      <Skeleton className={`h-8 ${champ}`} />
    </Field>
  );
}

/** La cadence d'une sauvegarde (`CronField`) : sa légende, les trois préréglages, la phrase du
 *  dépliant replié — qui disent la valeur enregistrée, donc en barres. */
function SkeletonCron() {
  return (
    <FieldSet className="gap-2">
      <FieldLegend variant="label">Cadence</FieldLegend>
      <Skeleton className="h-8 w-72 max-w-full" />
      <SkeletonLine hauteur="h-6" barre="h-4 w-56 max-w-full" />
    </FieldSet>
  );
}

/** Le résumé d'une section repliée : il dit des valeurs enregistrées, donc en barre. */
const resume = <SkeletonInline className="h-4 w-64 max-w-full" />;

/** Le squelette est inerte (`SkeletonZone`) : ses sections ne s'ouvrent ni ne se ferment
 *  d'elles-mêmes, seul « Tout déplier » de l'en-tête les change. */
const immobile = () => {};

/**
 * La page des paramètres pendant son chargement, à sa forme : les trois sections repliables,
 * ouvertes comme la page (`ouverts`, son état), et le bouton « Enregistrer » à droite — mêmes
 * grilles, libellés et hauteurs de champ que `SettingsPage`, pour que rien ne saute à
 * l'arrivée des données ; seules les valeurs sont en barres. L'en-tête de la page, lui, est
 * déjà le vrai.
 */
export function SettingsSkeleton({ ouverts }: { ouverts: Record<Section, boolean> }) {
  return (
    <SkeletonZone>
      <div className="flex flex-col gap-3">
        <SettingsSection
          titre="Sauvegardes"
          resume={RESUME_SAUVEGARDES}
          ouvert={ouverts.sauvegardes}
          onOuvertChange={immobile}
        >
          <BackupTable>
            <BackupSubsection titre="Base de données" note="comptes, droits, mandats, journal…">
              <SkeletonCron />
              <SkeletonField libelle="Copies conservées" champ="max-w-24" />
            </BackupSubsection>
            <BackupSubsection titre="Médias" note="photos de profil, bulletins d'adhésion">
              <SkeletonCron />
              <SkeletonField libelle="Copies conservées" champ="max-w-24" />
            </BackupSubsection>
          </BackupTable>
        </SettingsSection>

        <SettingsSection
          titre="Taille maximale des envois"
          resume={resume}
          ouvert={ouverts.envois}
          onOuvertChange={immobile}
        >
          <div className="grid gap-5 sm:grid-cols-3">
            <SkeletonField libelle="Photo de profil" champ="max-w-36" />
            <SkeletonField libelle="Bulletin d'adhésion (PDF)" champ="max-w-36" />
            <SkeletonField libelle="Plafond global d'une requête" champ="max-w-36" />
          </div>
        </SettingsSection>

        <SettingsSection
          titre="Mandat"
          resume={resume}
          ouvert={ouverts.mandat}
          onOuvertChange={immobile}
        >
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {/* La date : légende, puis le jour et le mois sur une ligne. */}
            <FieldSet className="gap-2">
              <FieldLegend variant="label">Date de changement de mandat</FieldLegend>
              <div className="flex items-center gap-2">
                <Skeleton className="h-8 w-16" />
                <Skeleton className="h-8 w-36" />
              </div>
            </FieldSet>
            <SkeletonField libelle="Première année de mandat" champ="max-w-24" />
            <div className="flex flex-col gap-2">
              <span className="text-sm leading-snug text-muted-foreground">
                Année de mandat en cours
              </span>
              <SkeletonLine hauteur="h-8" barre="h-4 w-20" />
            </div>
          </div>
        </SettingsSection>
      </div>

      {/* La vraie `SaveBar` collante, au repos : le squelette suit sa forme sans la recopier. */}
      <SaveBar collante desactive />
    </SkeletonZone>
  );
}
