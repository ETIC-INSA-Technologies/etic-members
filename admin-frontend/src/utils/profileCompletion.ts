import type { MeResponse } from "../types/api";

/**
 * Profile-completion prompt: when a member logs in (admin UI or SSO towards a satellite)
 * with required profile information missing, a dialog invites them to fill it in
 * (`ProfileCompletionDialog`). "Complete" means:
 *   - person account: civility, first name, last name, phone and birth date all set
 *     (the profile photo is optional and never triggers the prompt);
 *   - functional account: role set.
 */
export function isProfileComplete(me: MeResponse): boolean {
  if (me.account_type === "functional") {
    return !!me.role?.trim();
  }
  return !!(
    me.gender &&
    me.first_name?.trim() &&
    me.last_name?.trim() &&
    me.phone?.trim() &&
    me.birth_date
  );
}

/**
 * True when the completion dialog should open for this member: profile incomplete AND the
 * member may actually save it (without `profile.update` the invitation would be a dead
 * end — the backend would 403 the save).
 */
export function shouldPromptProfileCompletion(
  me: MeResponse | null,
  hasPermission: (permission: string) => boolean,
): boolean {
  if (!me) return false;
  const canEdit =
    hasPermission("eticmembers.profile.update") || hasPermission("eticmembers.members.manage");
  return canEdit && !isProfileComplete(me);
}

// "Ignorer" only silences the prompt for the current browser session (per tab): the next
// login asks again. Cleared on logout so a fresh login re-prompts even in the same tab.
const DISMISS_KEY = "etic_profile_prompt_dismissed";

export function isProfilePromptDismissed(): boolean {
  return sessionStorage.getItem(DISMISS_KEY) === "1";
}

export function dismissProfilePrompt(): void {
  sessionStorage.setItem(DISMISS_KEY, "1");
}

export function clearProfilePromptDismissal(): void {
  sessionStorage.removeItem(DISMISS_KEY);
}
