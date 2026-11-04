import { Button, Field, FieldLabel, FieldLegend, FieldSet, SectionCard, Skeleton } from "@etic-insa/ui";
import { SkeletonInline, SkeletonLine, SkeletonZone } from "../../components/Skeletons";
import { BackupSubsection } from "./BackupSubsection";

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

/**
 * La page des paramètres pendant son chargement, à sa forme : la carte « Sauvegardes » sur
 * toute la largeur (deux colonnes séparées d'un filet), puis « Taille maximale des envois »
 * et « Mandat » côte à côte, et le bouton « Enregistrer » à droite — mêmes grilles, libellés et
 * hauteurs de champ que `SettingsPage`, pour que rien ne saute à l'arrivée des données ; seules
 * les valeurs sont en barres. L'en-tête de la page, lui, est déjà le vrai.
 */
export function SettingsSkeleton() {
  return (
    <SkeletonZone>
      <SectionCard titre="Sauvegardes">
        <div className="grid gap-6 md:grid-cols-2 md:divide-x md:[&>*:last-child]:pl-6 md:[&>*:first-child]:pr-6">
          <BackupSubsection titre="Base de données" note="comptes, droits, mandats, journal…">
            <SkeletonCron />
            <SkeletonField libelle="Copies conservées" champ="max-w-24" />
          </BackupSubsection>
          <BackupSubsection titre="Médias" note="photos de profil, bulletins d'adhésion">
            <SkeletonCron />
            <SkeletonField libelle="Copies conservées" champ="max-w-24" />
          </BackupSubsection>
        </div>
      </SectionCard>

      <div className="grid gap-6 lg:grid-cols-2">
        <SectionCard titre="Taille maximale des envois">
          <div className="flex flex-col gap-5">
            <SkeletonField libelle="Photo de profil" champ="max-w-36" />
            <SkeletonField libelle="Bulletin d'adhésion (PDF)" champ="max-w-36" />
            <SkeletonField libelle="Plafond global d'une requête" champ="max-w-36" />
          </div>
        </SectionCard>

        <SectionCard titre="Mandat">
          <div className="flex flex-col gap-5">
            {/* La date : légende, puis le jour et le mois sur une ligne. */}
            <FieldSet className="gap-2">
              <FieldLegend variant="label">Date de changement de mandat</FieldLegend>
              <div className="flex items-center gap-2">
                <Skeleton className="h-8 w-16" />
                <Skeleton className="h-8 w-36" />
              </div>
            </FieldSet>
            <SkeletonField libelle="Première année de mandat" champ="max-w-24" />
            <p className="text-sm text-muted-foreground">
              Année de mandat en cours : <SkeletonInline className="h-4 w-20" />
            </p>
          </div>
        </SectionCard>
      </div>

      {/* La `SaveBar` collante, sans modification : son cadre transparent, le bouton à droite. */}
      <div className="flex justify-end rounded-xl border border-transparent px-4 py-3">
        <Button disabled>Enregistrer</Button>
      </div>
    </SkeletonZone>
  );
}
