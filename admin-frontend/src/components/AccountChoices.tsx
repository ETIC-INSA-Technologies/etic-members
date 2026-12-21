import { Avatar, AvatarFallback, Item, ItemContent, ItemDescription, ItemMedia, ItemTitle, TooltipButton } from "@etic-insa/ui";
import { XIcon } from "lucide-react";
import type { AccountIdentity } from "../utils/memberName";

export interface AccountChoice extends AccountIdentity {
  /** Le choisir demande de s'y reconnecter d'abord. */
  disconnected: boolean;
}

/** Les comptes de la page de connexion, un bouton chacun : choisir suffit, rien à valider. Un
 *  compte déconnecté peut aussi être retiré de la liste. */
export function AccountChoices({
  label,
  accounts,
  disabled,
  onChoose,
  onForget,
}: {
  label: string;
  accounts: AccountChoice[];
  disabled: boolean;
  onChoose: (account: AccountChoice) => void;
  onForget: (memberId: string) => void;
}) {
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {accounts.map((account) => (
        <li key={account.memberId} className="flex items-center gap-1">
          <Item
            variant="outline"
            className="min-w-0 flex-1 cursor-pointer flex-nowrap text-left hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
            render={<button type="button" disabled={disabled} onClick={() => onChoose(account)} />}
          >
            <ItemMedia>
              <Avatar>
                <AvatarFallback>{account.initials}</AvatarFallback>
              </Avatar>
            </ItemMedia>
            {/* Nom et adresse longs : coupés plutôt que de pousser la carte. */}
            <ItemContent className="min-w-0">
              <ItemTitle className="block w-full truncate">{account.name}</ItemTitle>
              {account.email !== account.name ? (
                <ItemDescription className="truncate">{account.email}</ItemDescription>
              ) : null}
            </ItemContent>
            {account.disconnected ? (
              <span className="shrink-0 text-xs text-muted-foreground">Déconnecté</span>
            ) : null}
          </Item>
          {account.disconnected ? (
            <TooltipButton
              variant="ghost"
              size="icon"
              infobulle={`Retirer ${account.name} de la liste`}
              disabled={disabled}
              onClick={() => onForget(account.memberId)}
            >
              <XIcon />
            </TooltipButton>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
