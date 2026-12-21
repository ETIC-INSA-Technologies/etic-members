import { initiales } from "@etic-insa/ui";
import type { AccountType, MeResponse } from "../types/api";

interface NameParts {
  first_name: string | null;
  last_name: string | null;
  role: string | null;
  email: string;
  account_type: AccountType;
}

interface PersonNameParts {
  first_name?: string | null;
  last_name?: string | null;
  email: string;
  // Interdit de passer un `Member` (ou tout payload typé) à `personDisplayName` : le
  // compilateur refuse un `account_type`, dont la présence signale qu'il faut
  // `memberDisplayName` et sa branche compte fonctionnel. Sans ce garde-fou, l'oubli
  // dégraderait silencieusement le libellé au lieu d'échouer au typecheck.
  account_type?: never;
}

/**
 * Human label for a member. A functional account has no name, so it falls back to its
 * role (the position it represents); a person uses first + last name. Both fall back to
 * the e-mail when the primary label is empty.
 */
export function memberDisplayName(m: NameParts): string {
  if (m.account_type === "functional") {
    return m.role?.trim() || m.email;
  }
  return personDisplayName({ first_name: m.first_name, last_name: m.last_name, email: m.email });
}

/**
 * Label of a member known to be a person: first + last name, the e-mail when neither is
 * filled in. Use it on payloads that carry no `account_type` because a functional account
 * cannot appear there — mandate rows, for instance, a functional account holding no mandate.
 */
export function personDisplayName(m: PersonNameParts): string {
  const full = [m.first_name, m.last_name].filter(Boolean).join(" ").trim();
  return full || m.email;
}

/**
 * Initials used as the avatar fallback when a member has no photo: first + last name
 * initial, else the e-mail's first letter (which is what a functional account, having
 * no name, falls back to).
 */
export function memberInitials(m: {
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}): string {
  const first = m.first_name?.trim()?.[0] ?? "";
  const last = m.last_name?.trim()?.[0] ?? "";
  const initials = `${first}${last}`.toUpperCase();
  return initials || m.email?.trim()?.[0]?.toUpperCase() || "?";
}

// --- Connected member (`/me`) ------------------------------------------------
// The name parts live under `me.profile`, which the server omits without
// `eticmembers.profile.read`. These two wrappers keep the fallback in one place: a member
// who may not read their profile is labelled by their e-mail. They also avoid passing `me`
// straight to the helpers above — every name field being optional there, a missing
// `profile` would silently degrade the label instead of failing to typecheck.

export function meDisplayName(me: MeResponse): string {
  return memberDisplayName({
    first_name: me.profile?.first_name ?? null,
    last_name: me.profile?.last_name ?? null,
    role: me.profile?.role ?? null,
    email: me.email,
    account_type: me.account_type,
  });
}

/** De quoi reconnaître un compte connecté dans une liste de comptes. */
export interface AccountIdentity {
  memberId: string;
  name: string;
  email: string;
  initials: string;
}

/** Initiales du nom affiché, comme pour les comptes que seul le cookie SSO connaît : un compte de
 *  poste montre celles de son rôle, pas la première lettre de son adresse. */
export function meIdentity(me: MeResponse): AccountIdentity {
  const name = meDisplayName(me);
  return { memberId: me.member_id, name, email: me.email, initials: initiales(name, me.email) };
}

export function meInitials(me: MeResponse): string {
  return memberInitials({
    first_name: me.profile?.first_name,
    last_name: me.profile?.last_name,
    email: me.email,
  });
}
