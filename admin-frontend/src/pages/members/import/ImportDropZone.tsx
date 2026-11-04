import { Badge, ExplainedBadge, FileDropZone, TooltipButton } from "@etic-insa/ui";
import { DownloadIcon } from "lucide-react";
import { SkeletonLine } from "../../../components/Skeletons";
import type { MemberImportFieldSpec } from "../../../types/api";

/** Un champ importable, avec son aide en infobulle quand il en a une. */
function FieldBadge({ field }: { field: MemberImportFieldSpec }) {
  const badge = (
    <Badge variant={field.required ? "default" : "secondary"}>
      {field.label}
      {field.required ? " (obligatoire)" : ""}
    </Badge>
  );
  if (!field.help) return badge;
  return <ExplainedBadge explication={field.help}>{badge}</ExplainedBadge>;
}

/** Largeurs des barres des champs importables pendant le chargement : la dizaine de badges
 *  réels, à leur largeur approchée. */
const CHAMPS_EN_CHARGEMENT = [
  "w-30", "w-14", "w-16", "w-11", "w-19", "w-30", "w-14", "w-20", "w-16", "w-13",
];

/**
 * Step 1: drop the file, or fetch one of the two models.
 *
 * The drop zone accepts any file: `handleFile` checks the extension and the size itself, with
 * messages that say what to do (« Enregistrer sous… CSV »), which the zone's generic refusal
 * could not.
 *
 * `fields` à `null` : la spécification des champs se charge encore. La zone garde ses textes
 * (fixes, ils font sa hauteur) mais ne prend rien, faute de quoi lire le fichier ; seuls les
 * champs sont en barres.
 */
export function ImportDropZone({
  onFile,
  onDownloadSample,
  fields,
}: {
  onFile: (file: File) => void;
  onDownloadSample: (kind: "google" | "etic") => void;
  fields: MemberImportFieldSpec[] | null;
}) {
  const enChargement = fields === null;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <FileDropZone
          disabled={enChargement}
          titre="Glissez votre fichier CSV ici"
          description={
            "Deux formats sont acceptés : celui de l'import en masse d'utilisateurs Google " +
            "Workspace, et le format complet propre à ETIC Members. Les colonnes inconnues sont " +
            "ignorées, jamais bloquantes."
          }
          libelleBouton="Choisir un fichier"
          onChoisir={([file]) => onFile(file)}
        />
        <div className="flex flex-wrap justify-center gap-2">
          <TooltipButton
            variant="outline"
            disabled={enChargement}
            onClick={() => onDownloadSample("etic")}
            infobulle="Toutes les informations d'un membre, avec des colonnes explicites. Pour ETIC Members uniquement."
          >
            <DownloadIcon data-icon="inline-start" />
            Exemple ETIC Members (tous les champs)
          </TooltipButton>
          <TooltipButton
            variant="outline"
            disabled={enChargement}
            onClick={() => onDownloadSample("google")}
            infobulle="Le modèle Google Workspace, importable tel quel dans la console Google comme dans ETIC Members."
          >
            <DownloadIcon data-icon="inline-start" />
            Exemple Google Workspace
          </TooltipButton>
        </div>
      </div>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">Champs importables</h3>
        {enChargement ? (
          <div aria-hidden className="flex flex-wrap gap-1.5">
            {/* Dans une ligne de 21 px, celle d'un badge dans sa liste. */}
            {CHAMPS_EN_CHARGEMENT.map((largeur, index) => (
              <SkeletonLine key={index} hauteur="h-[21px]" barre={`h-5 rounded-full ${largeur}`} />
            ))}
          </div>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {fields.map((field) => (
              <li key={field.key}>
                <FieldBadge field={field} />
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">
          <strong className="font-medium text-foreground">Exemple ETIC Members</strong> : une
          colonne par champ ci-dessus, avec des en-têtes explicites. C'est le seul modèle qui
          couvre tout — la date de naissance, le statut, les identifiants HubSpot / Slack et le
          poste n'existent pas chez Google. La colonne « Poste » attend le nom exact d'un poste
          (page Pôles et postes) : elle pré-remplit le poste d'affectation de la ligne.
        </p>
        <p className="text-sm text-muted-foreground">
          <strong className="font-medium text-foreground">Exemple Google Workspace</strong> : le
          modèle de l'import en masse, à la colonne près. Le même fichier crée les comptes Google
          des nouvelles recrues <em>et</em> les importe ici — mais il ne peut pas porter les
          champs que Google ne connaît pas (saisissez-les dans le tableau après l'analyse). N'y
          ajoutez pas de colonne : Google refuse un fichier dont il ne reconnaît pas les en-têtes.
        </p>
      </section>
    </div>
  );
}
