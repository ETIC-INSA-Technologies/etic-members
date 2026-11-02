import { SelectContent, SelectItem } from "@etic-insa/ui";
import { MEMBER_STATUS_OPTIONS } from "../types/api";

/**
 * Les statuts d'un membre, en options d'un `Select`. `verrouDesactive` : « Désactivé » grisé,
 * la raison sous son libellé (sur son propre compte, que nul ne désactive).
 */
export function MemberStatusSelectContent({ verrouDesactive }: { verrouDesactive?: string }) {
  return (
    <SelectContent>
      {MEMBER_STATUS_OPTIONS.map((o) => {
        const verrou = o.value === "disabled" ? verrouDesactive : undefined;
        return (
          <SelectItem
            key={o.value}
            value={o.value}
            disabled={verrou !== undefined}
            description={verrou}
          >
            {o.label}
          </SelectItem>
        );
      })}
    </SelectContent>
  );
}
