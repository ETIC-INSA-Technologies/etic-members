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
  const profile = me.profile;
  // Sans `eticmembers.profile.read`, le serveur ne renvoie pas ces champs : on ne peut donc
  // rien affirmer de leur complétude. `shouldPromptProfileCompletion` court-circuite ce cas.
  if (!profile) return false;
  if (me.account_type === "functional") {
    return !!profile.role?.trim();
  }
  return !!(
    profile.gender &&
    profile.first_name?.trim() &&
    profile.last_name?.trim() &&
    profile.phone?.trim() &&
    profile.birth_date
  );
}

/**
 * True when the completion dialog should open for this member: profile incomplete AND the
 * member may actually save it (without `profile.update` the invitation would be a dead
 * end — the backend would 403 the save).
 *
 * A member who cannot *read* their profile (`profile` absent from `/me`) is never prompted:
 * the dialog pre-fills from fields it has not received, so it would ask them to re-enter
 * data they are not allowed to see.
 */
export function shouldPromptProfileCompletion(
  me: MeResponse | null,
  hasPermission: (permission: string) => boolean,
): boolean {
  if (!me || !me.profile) return false;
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
