import type { AccountType } from "../types/api";

interface NameParts {
  first_name: string | null;
  last_name: string | null;
  role: string | null;
  email: string;
  account_type: AccountType;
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
