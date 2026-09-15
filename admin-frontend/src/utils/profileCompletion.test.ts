import { describe, expect, it } from "vitest";

import { isProfileComplete, shouldPromptProfileCompletion } from "./profileCompletion";
import type { MeProfile, MeResponse } from "../types/api";

/**
 * `overrides` patches the nested `profile` block, which is where the personal fields now
 * live. Pass `profile: null` to model a member without `eticmembers.profile.read`.
 */
function me(
  overrides: Partial<MeProfile> & { account_type?: MeResponse["account_type"] },
  profilePresent = true,
): MeResponse {
  const { account_type = "person", ...profileOverrides } = overrides;
  return {
    member_id: "11111111-1111-1111-1111-111111111111",
    google_sub: "sub",
    email: "alice@etic-insa.com",
    account_type,
    status: "active",
    groups: [],
    permissions: ["eticmembers.profile.update"],
    is_superadmin: false,
    preferences: { theme: "system" },
    profile: profilePresent
      ? {
          gender: "female",
          first_name: "Alice",
          last_name: "Durand",
          role: null,
          phone: "+33612345678",
          birth_date: "2003-05-14",
          notes: null,
          profile_picture_url: null,
          ...profileOverrides,
        }
      : null,
  };
}

const hasProfileUpdate = (p: string) => p === "eticmembers.profile.update";
const hasNothing = () => false;

describe("isProfileComplete", () => {
  it("is complete for a person with civility, name, phone and birth date", () => {
    expect(isProfileComplete(me({}))).toBe(true);
  });

  it("flags each missing person field (the photo stays optional)", () => {
    expect(isProfileComplete(me({ gender: null }))).toBe(false);
    expect(isProfileComplete(me({ first_name: null }))).toBe(false);
    expect(isProfileComplete(me({ last_name: "  " }))).toBe(false);
    expect(isProfileComplete(me({ phone: null }))).toBe(false);
    expect(isProfileComplete(me({ birth_date: null }))).toBe(false);
    expect(isProfileComplete(me({ profile_picture_url: null }))).toBe(true);
  });

  it("only requires the role on a functional account", () => {
    const base = {
      account_type: "functional" as const,
      gender: null,
      first_name: null,
      last_name: null,
      phone: null,
      birth_date: null,
    };
    expect(isProfileComplete(me({ ...base, role: "Trésorier" }))).toBe(true);
    expect(isProfileComplete(me({ ...base, role: null }))).toBe(false);
  });
});

describe("shouldPromptProfileCompletion", () => {
  it("prompts an incomplete member who may save", () => {
    expect(shouldPromptProfileCompletion(me({ phone: null }), hasProfileUpdate)).toBe(true);
  });

  it("does not prompt when the profile is complete", () => {
    expect(shouldPromptProfileCompletion(me({}), hasProfileUpdate)).toBe(false);
  });

  it("does not prompt without the permission to save (dead-end dialog)", () => {
    expect(shouldPromptProfileCompletion(me({ phone: null }), hasNothing)).toBe(false);
  });

  it("does not prompt before /me is loaded", () => {
    expect(shouldPromptProfileCompletion(null, hasProfileUpdate)).toBe(false);
  });

  it("does not prompt a member who may not read their profile", () => {
    // No `profile.read` -> the server sends no personal field, so the dialog would ask the
    // member to re-enter data it never received (and cannot show back to them).
    expect(shouldPromptProfileCompletion(me({}, false), hasProfileUpdate)).toBe(false);
  });
});
