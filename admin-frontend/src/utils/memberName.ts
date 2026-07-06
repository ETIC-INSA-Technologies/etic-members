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
