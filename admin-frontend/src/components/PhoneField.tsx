import { Field } from "./Field";
import { NO_AUTOFILL } from "../utils/noAutofill";

interface PhoneFieldProps {
  /** Unique id on the page, wired to the label. */
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  /** Marks the field as mandatory (asterisk + native `required` on the input). */
  required?: boolean;
}

/**
 * The one way to edit a member's phone number, wherever that happens (admin form,
 * own profile): same label, same help line, same password-manager opt-out.
 */
export function PhoneField({
  id,
  value,
  onChange,
  disabled,
  placeholder = "+33 6 12 34 56 78",
  required = false,
}: PhoneFieldProps) {
  return (
    <Field
      label="Téléphone"
      htmlFor={id}
      required={required}
      help="Format français ou international (ex. 06 12 34 56 78)."
    >
      <input
        id={id}
        // `type="search"`, not `type="tel"`: LastPass keys off the type and decorates every
        // tel field whatever the NO_AUTOFILL markers say. `inputMode` keeps the phone keypad
        // on mobile, which is all `tel` bought us here — it validates nothing.
        type="search"
        inputMode="tel"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        {...NO_AUTOFILL}
      />
    </Field>
  );
}
