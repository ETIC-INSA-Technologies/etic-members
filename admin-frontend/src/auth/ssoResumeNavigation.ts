import { ssoApi } from "../api/sso";

/**
 * Navigate back to the API's SSO authorization endpoint after a login (or a profile prompt).
 *
 * The cookie the endpoint reads is normally set by the login exchange; it is (re)established
 * here from the Bearer session first, so that a session that predates the cookie — or a
 * mock-mode session, which never goes through the exchange — is not bounced back to login.
 * Best effort: the endpoint reports a missing cookie itself, without looping.
 *
 * `resume` must already be validated (`utils/ssoResume.ts`): this is a full navigation.
 */
export async function resumeSso(resume: string): Promise<void> {
  try {
    await ssoApi.establishSession();
  } catch {
    /* the server endpoint will say so, once */
  }
  window.location.assign(resume);
}
