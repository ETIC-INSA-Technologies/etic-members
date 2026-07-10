/** Mirrors `BOOTSTRAP_SUB_PREFIX` in backend/app/core/constants.py. */
const BOOTSTRAP_SUB_PREFIX = "bootstrap:";

/**
 * A member created from an e-mail alone carries `bootstrap:<email>` as their `google_sub`
 * until their first login, where the real Google subject replaces it. That placeholder is an
 * implementation detail, never an identifier worth showing.
 */
export function isBootstrapSub(googleSub: string): boolean {
  return googleSub.startsWith(BOOTSTRAP_SUB_PREFIX);
}
