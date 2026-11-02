import { useState } from "react";
import { FormField, NO_AUTOFILL, PhoneInput } from "@etic-insa/ui";

/** Ce que dit le champ (et ce que l'appelant affiche pour bloquer l'envoi) quand le numéro
 *  tapé n'est pas complet. Le serveur garde sa propre vérification. */
export const PHONE_INVALID_MESSAGE = "Numéro de téléphone incomplet ou invalide.";

interface PhoneFieldProps {
  /** Identifiant du champ du numéro (relié au libellé) ; généré s'il manque. */
  id?: string;
  /** Numéro E.164 (« +33612345678 »), texte brut tant qu'il est incomplet, ou "". */
  value: string;
  /**
   * Reçoit le numéro (E.164 dès qu'il a une longueur possible, sinon le texte tapé) et sa
   * validité : vrai pour un champ vide ou un numéro complet et plausible pour son pays. Un
   * numéro non valide doit bloquer l'envoi (voir {@link PHONE_INVALID_MESSAGE}).
   */
  onChange: (value: string, valid: boolean) => void;
  disabled?: boolean;
  /** Par défaut, un numéro d'exemple du pays choisi. */
  placeholder?: string;
  /** Champ obligatoire (astérisque + `required` sur le champ du numéro). */
  required?: boolean;
  /** Erreur imposée par l'appelant (après une tentative d'envoi, par exemple). Sans elle, le
   *  champ dit lui-même qu'un numéro est incomplet, une fois qu'on l'a quitté. */
  error?: string;
  className?: string;
}

/**
 * La seule façon de saisir le téléphone d'un membre (fiche d'administration, complétion et
 * page de profil) : même libellé, sélecteur de pays (France par défaut), et les
 * gestionnaires de mots de passe tenus à l'écart.
 */
export function PhoneField({
  id,
  value,
  onChange,
  disabled,
  placeholder,
  required = false,
  error,
  className,
}: PhoneFieldProps) {
  // Dernier numéro émis et sa validité : une valeur venue d'ailleurs (le serveur, qui ne
  // garde que des numéros normalisés) est tenue pour valide.
  const [emitted, setEmitted] = useState<{ value: string; valid: boolean } | null>(null);
  // L'erreur attend qu'on quitte le champ : pendant la frappe, tout numéro est incomplet.
  const [left, setLeft] = useState(false);
  const valid = !value.trim() || emitted?.value !== value || emitted.valid;

  return (
    <FormField
      libelle="Téléphone"
      id={id}
      obligatoire={required}
      className={className}
      erreur={error ?? (!valid && left ? PHONE_INVALID_MESSAGE : undefined)}
    >
      <PhoneInput
        valeur={value}
        paysParDefaut="FR"
        onValeurChange={(next, { valide }) => {
          const nextValid = valide || !next.trim();
          setEmitted({ value: next, valid: nextValid });
          setLeft(false);
          onChange(next, nextValid);
        }}
        onBlur={() => setLeft(true)}
        disabled={disabled}
        placeholder={placeholder}
        // `type="search"`, pas `type="tel"` : LastPass se fie au type et décore tout champ
        // tel, quoi que disent les marqueurs de NO_AUTOFILL. `inputMode` (posé par PhoneInput)
        // garde le pavé téléphonique sur mobile.
        type="search"
        {...NO_AUTOFILL}
      />
    </FormField>
  );
}
