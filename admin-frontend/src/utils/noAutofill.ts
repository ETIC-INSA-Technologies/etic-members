/**
 * Attributes that keep password managers away from a field.
 *
 * `autoComplete="off"` alone is widely ignored — LastPass, 1Password and Bitwarden each
 * need their own opt-out, so all four have to travel together. Spread this into any input
 * a password manager should not decorate (identity fields, admin search boxes, …).
 */
export const NO_AUTOFILL = {
  autoComplete: "off",
  "data-1p-ignore": true,
  "data-lpignore": "true",
  "data-bwignore": true,
} as const;
