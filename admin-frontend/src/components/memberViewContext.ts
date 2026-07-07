import { createContext, useContext } from "react";
import type { AccountType } from "../types/api";

/**
 * Lets the member detail page (served at ``/members/:id`` for both account types) tell
 * the sidebar which kind of account is being viewed, so the correct nav item — "Comptes
 * membres" vs "Comptes fonctionnels" — is highlighted. ``null`` means no member view.
 */
export interface MemberViewContextValue {
  setViewedAccountType: (accountType: AccountType | null) => void;
}

export const MemberViewContext = createContext<MemberViewContextValue>({
  setViewedAccountType: () => {},
});

export function useMemberView(): MemberViewContextValue {
  return useContext(MemberViewContext);
}
