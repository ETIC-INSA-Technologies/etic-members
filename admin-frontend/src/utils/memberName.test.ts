import { describe, expect, it } from "vitest";

import { memberDisplayName, memberInitials, personDisplayName } from "./memberName";

const person = {
  first_name: "Alice",
  last_name: "Durand",
  role: null,
  email: "alice@etic-insa.com",
  account_type: "person" as const,
};

const functional = {
  first_name: null,
  last_name: null,
  role: "Trésorier",
  email: "tresorier@etic-insa.com",
  account_type: "functional" as const,
};

describe("memberDisplayName", () => {
  it("uses first + last name for a person", () => {
    expect(memberDisplayName(person)).toBe("Alice Durand");
  });

  it("uses the role for a functional account, ignoring any stray name", () => {
    expect(memberDisplayName({ ...functional, first_name: "Ghost" })).toBe("Trésorier");
  });

  it("falls back to the e-mail when the primary label is missing", () => {
    expect(memberDisplayName({ ...person, first_name: null, last_name: null })).toBe(
      "alice@etic-insa.com",
    );
    expect(memberDisplayName({ ...functional, role: null })).toBe("tresorier@etic-insa.com");
  });

  it("treats a whitespace-only label as missing, not as a blank name", () => {
    expect(memberDisplayName({ ...functional, role: "   " })).toBe("tresorier@etic-insa.com");
    expect(memberDisplayName({ ...person, first_name: " ", last_name: " " })).toBe(
      "alice@etic-insa.com",
    );
  });

  it("renders a person with only one of the two names", () => {
    expect(memberDisplayName({ ...person, last_name: null })).toBe("Alice");
    expect(memberDisplayName({ ...person, first_name: null })).toBe("Durand");
  });
});

describe("personDisplayName", () => {
  it("joins the names of a payload that carries no account type", () => {
    expect(personDisplayName({ first_name: "Alice", last_name: "Durand", email: "a@b.c" })).toBe(
      "Alice Durand",
    );
  });

  it("falls back to the e-mail rather than rendering a blank label", () => {
    expect(personDisplayName({ email: "a@b.c" })).toBe("a@b.c");
    expect(personDisplayName({ first_name: " ", last_name: null, email: "a@b.c" })).toBe("a@b.c");
  });
});

describe("memberInitials", () => {
  it("takes the first letter of each name, uppercased", () => {
    expect(memberInitials(person)).toBe("AD");
  });

  it("falls back to the e-mail initial when there is no name", () => {
    expect(memberInitials(functional)).toBe("T");
  });

  it("returns '?' rather than an empty avatar when everything is missing", () => {
    expect(memberInitials({})).toBe("?");
    expect(memberInitials({ first_name: "  ", email: "" })).toBe("?");
  });
});
