import { describe, expect, it } from "vitest";
import {
  loginSearch,
  loginSearchForProtectedPage,
  normalizeLoginNext,
  normalizeSsoResume,
  readSsoResume,
  SERVER_AUTHORIZE_URL,
} from "./ssoResume";

// In tests VITE_API_BASE_URL is unset: the config falls back to http://localhost:8000/api/v1.
const AUTHORIZE = "http://localhost:8000/api/v1/auth/sso/authorize";

describe("ssoResume", () => {
  it("targets the API's authorization endpoint", () => {
    expect(SERVER_AUTHORIZE_URL).toBe(AUTHORIZE);
  });

  it("accepts a resume URL only on the exact path", () => {
    const query = "?app=eticdocs&_sso_attempt=1";
    expect(normalizeSsoResume(`${AUTHORIZE}${query}`)).toBe(`${AUTHORIZE}${query}`);
    expect(normalizeSsoResume(AUTHORIZE)).toBe(AUTHORIZE);
    // Another path, a subpath, a scheme trick: all refused.
    expect(normalizeSsoResume("http://localhost:8000/api/v1/me")).toBeNull();
    expect(normalizeSsoResume(`${AUTHORIZE}/../me`)).toBeNull();
    expect(normalizeSsoResume("javascript:alert(1)")).toBeNull();
    expect(normalizeSsoResume("javascript:/api/v1/auth/sso/authorize")).toBeNull();
    expect(normalizeSsoResume("")).toBeNull();
    expect(normalizeSsoResume(null)).toBeNull();
  });

  it("compares the path byte for byte: case, trailing slash and percent-encoding all differ", () => {
    // URL paths are case-sensitive; the API would 404 on these, the SPA must not send anyone there.
    expect(normalizeSsoResume("http://localhost:8000/api/v1/auth/sso/Authorize?app=x")).toBeNull();
    expect(normalizeSsoResume("http://localhost:8000/API/v1/auth/sso/authorize?app=x")).toBeNull();
    expect(normalizeSsoResume(`${AUTHORIZE}/?app=x`)).toBeNull();
    expect(normalizeSsoResume(`${AUTHORIZE}/`)).toBeNull();
    // `%61` is `a`: the URL parser keeps the escape as is, so the path is not the endpoint's.
    expect(normalizeSsoResume("http://localhost:8000/api/v1/auth/sso/%61uthorize?app=x")).toBeNull();
    expect(normalizeSsoResume("http://localhost:8000/api/v1/auth/sso/authoriz%65")).toBeNull();
  });

  it("drops a fragment: only the query string travels back to the API", () => {
    expect(normalizeSsoResume(`${AUTHORIZE}?app=eticdocs#fragment`)).toBe(`${AUTHORIZE}?app=eticdocs`);
    expect(normalizeSsoResume(`${AUTHORIZE}#fragment`)).toBe(AUTHORIZE);
  });

  it("always navigates to the configured API origin, whatever the resume's origin", () => {
    // Behind a reverse proxy the API sees itself as http://… : the resume must still work.
    expect(normalizeSsoResume("http://auth.etic-insa.com/api/v1/auth/sso/authorize?app=eticdocs")).toBe(
      `${AUTHORIZE}?app=eticdocs`,
    );
    // Protocol-relative: same treatment, never a navigation to that host.
    expect(normalizeSsoResume("//evil.example.com/api/v1/auth/sso/authorize?a=1")).toBe(
      `${AUTHORIZE}?a=1`,
    );
    expect(normalizeSsoResume("http://localhost:8001/api/v1/auth/sso/authorize?state=x")).toBe(
      `${AUTHORIZE}?state=x`,
    );
    // Another host can only ever lead back to this API's own endpoint, never to itself.
    expect(normalizeSsoResume("https://evil.example.com/api/v1/auth/sso/authorize?a=1")).toBe(
      `${AUTHORIZE}?a=1`,
    );
    expect(normalizeSsoResume("/api/v1/auth/sso/authorize?app=eticdocs")).toBe(
      `${AUTHORIZE}?app=eticdocs`,
    );
  });

  it("reads the validated resume parameter from a query string", () => {
    const resume = `${AUTHORIZE}?app=eticdocs&state=x&_sso_attempt=1`;
    expect(readSsoResume(`?resume=${encodeURIComponent(resume)}`)).toBe(resume);
    expect(readSsoResume("?resume=https%3A%2F%2Fevil.example.com%2F")).toBeNull();
    const proxied = "http://auth.etic-insa.com/api/v1/auth/sso/authorize?app=eticdocs";
    expect(readSsoResume(`?resume=${encodeURIComponent(proxied)}`)).toBe(
      `${AUTHORIZE}?app=eticdocs`,
    );
    expect(readSsoResume("")).toBeNull();
  });
});

describe("loginSearchForProtectedPage", () => {
  const resume = `${AUTHORIZE}?app=eticdocs&state=x`;

  it("ne garde que la reprise, normalisée et sans _profile_prompted", () => {
    const search = `?tab=1&resume=${encodeURIComponent(`http://auth.etic-insa.com/api/v1/auth/sso/authorize?app=eticdocs&_profile_prompted=1&state=x`)}`;
    expect(new URLSearchParams(loginSearchForProtectedPage(search)).get("resume")).toBe(resume);
  });

  it("laisse intacte une reprise sans marqueur", () => {
    expect(loginSearchForProtectedPage(`?resume=${encodeURIComponent(resume)}`)).toBe(
      `?resume=${encodeURIComponent(resume)}`,
    );
  });

  it("rend une query vide sans reprise valide", () => {
    expect(loginSearchForProtectedPage("?tab=1")).toBe("");
    expect(loginSearchForProtectedPage("?resume=https%3A%2F%2Fevil.example.com%2F")).toBe("");
  });
});

describe("normalizeLoginNext", () => {
  it("garde un chemin interne, avec sa query et son ancre", () => {
    expect(normalizeLoginNext("/members/12?tab=groups#x")).toBe("/members/12?tab=groups#x");
  });

  it("refuse tout ce qui pourrait sortir de l'application (redirection ouverte)", () => {
    for (const candidate of [
      "//evil.example.com/x",
      "/\\evil.example.com/x",
      "https://evil.example.com/",
      "javascript:alert(1)",
      "members",
      "",
      null,
    ]) {
      expect(normalizeLoginNext(candidate)).toBeNull();
    }
  });

  it("refuse les pages de login (boucle) et l'accueil (déjà la destination par défaut)", () => {
    expect(normalizeLoginNext("/login?next=%2Fmembers")).toBeNull();
    expect(normalizeLoginNext("/auth/callback?code=x")).toBeNull();
    expect(normalizeLoginNext("/")).toBeNull();
  });
});

describe("loginSearch", () => {
  it("laisse la reprise SSO primer sur la page interne, et rend vide sans l'une ni l'autre", () => {
    const resume = `${AUTHORIZE}?app=eticdocs`;
    expect(loginSearch(resume, "/profile")).toBe(`?resume=${encodeURIComponent(resume)}`);
    expect(loginSearch(null, "/profile?tab=1")).toBe(`?next=${encodeURIComponent("/profile?tab=1")}`);
    expect(loginSearch(null, "//evil.example.com/x")).toBe("");
    expect(loginSearch(null, null)).toBe("");
  });
});
