import { useEffect, useState } from "react";
import { aPermission } from "@etic-insa/auth";
import { meApi } from "../api/me";
import { useAuth } from "../auth/AuthContext";
import type { MeResponse } from "../types/api";
import { shouldPromptProfileCompletion } from "../utils/profileCompletion";
import { ssoAccountOf } from "../utils/ssoResume";

export interface SsoProfileAccount {
  me: MeResponse;
  token: string;
}

/**
 * Une application attend sur `/profile?resume=…` que le profil **du compte qui l'ouvre** soit
 * complété, et ce compte n'est pas forcément celui d'ETIC Members. Qui interroger :
 *
 * - `"active"` — le compte actif (ou aucune application n'attend) ;
 * - `"loading"` — un autre compte, dont on relit le profil ;
 * - un compte — un autre, dont le profil est à compléter, sans en faire le compte actif ;
 * - `null` — un autre, pour qui il n'y a rien à demander : profil complet, ou que cette page ne
 *   peut ni lire ni compléter (pas de jeton ici, API en panne). L'application n'attend pas pour
 *   autant, et on n'interroge jamais un compte à la place d'un autre.
 */
export function useSsoProfileAccount(
  resume: string | null,
): "active" | "loading" | SsoProfileAccount | null {
  const { me, otherAccounts } = useAuth();
  const memberId = ssoAccountOf(resume);
  const isOther = !!memberId && memberId !== me?.member_id;
  const token = isOther
    ? (otherAccounts.find((account) => account.memberId === memberId)?.token ?? null)
    : null;

  const [loaded, setLoaded] = useState<{ token: string; me: MeResponse | null } | null>(null);
  useEffect(() => {
    if (!token) return;
    let current = true;
    meApi
      .getAs(token)
      .catch(() => null)
      .then((account) => {
        if (current) setLoaded({ token, me: account });
      });
    return () => {
      current = false;
    };
  }, [token]);

  if (!isOther) return "active";
  if (!token) return null;
  if (loaded?.token !== token) return "loading";
  const account = loaded.me;
  return account && shouldPromptProfileCompletion(account, (code) => aPermission(account, code))
    ? { me: account, token }
    : null;
}
