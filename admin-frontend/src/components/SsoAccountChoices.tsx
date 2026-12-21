import { useEffect, useState } from "react";
import { ErrorBanner, initiales, Loading } from "@etic-insa/ui";
import { ssoApi } from "../api/sso";
import { useAuth } from "../auth/AuthContext";
import { meIdentity } from "../utils/memberName";
import type { AccountIdentity } from "../utils/memberName";
import { AccountChoices } from "./AccountChoices";
import type { AccountChoice } from "./AccountChoices";

/**
 * Avec quel compte ouvrir l'application qui attend ? Les comptes que cet onglet connaît (actif et
 * en attente), plus ceux que seul le cookie SSO connaît : un onglet ouvert par une application
 * n'a pas forcément de session ici alors que le navigateur, lui, est bien connecté. Pour la même
 * raison, un compte sans jeton ici n'est déconnecté que si le cookie ne le connaît pas non plus.
 */
export function SsoAccountChoices({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (account: AccountChoice) => void;
}) {
  const { me, sessionExpired, otherAccounts, forgetAccount } = useAuth();
  const [fromCookies, setFromCookies] = useState<AccountIdentity[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let current = true;
    ssoApi
      .accounts()
      .then((accounts) => {
        if (!current) return;
        setFromCookies(
          accounts.map((account) => ({
            memberId: account.member_id,
            name: account.display_name,
            email: account.email,
            initials: initiales(account.display_name, account.email),
          })),
        );
      })
      .catch((err) => {
        if (!current) return;
        // Les comptes connus de cet onglet restent proposés.
        setFromCookies([]);
        setError(err);
      });
    return () => {
      current = false;
    };
  }, []);

  if (!fromCookies) return <Loading libelle="Recherche des comptes connectés…" />;

  const isKnownByCookie = (memberId: string) => fromCookies.some((a) => a.memberId === memberId);
  const known: AccountChoice[] = [
    ...(me && !sessionExpired ? [{ ...meIdentity(me), disconnected: false }] : []),
    ...otherAccounts.map((account) => ({
      ...account,
      disconnected: !account.token && !isKnownByCookie(account.memberId),
    })),
  ];
  const accounts = [
    ...known,
    ...fromCookies
      .filter((a) => !known.some((k) => k.memberId === a.memberId))
      .map((account) => ({ ...account, disconnected: false })),
  ];

  return (
    <>
      <ErrorBanner erreur={error} />
      {accounts.length > 0 ? (
        <AccountChoices
          label="Comptes"
          accounts={accounts}
          disabled={disabled}
          onChoose={onChoose}
          onForget={forgetAccount}
        />
      ) : null}
    </>
  );
}
