import { describe, expect, it } from "vitest";
import {
  buildServerAuthorizeUrl,
  normalizeSsoResume,
  readSsoResume,
  SERVER_AUTHORIZE_URL,
} from "./ssoResume";

// In tests VITE_API_BASE_URL is unset: the config falls back to http://localhost:8000/api/v1.
const AUTHORIZE = "http://localhost:8000/api/v1/auth/sso/authorize";

describe("ssoResume", () => {
  it("targets the API's authorization endpoint", () => {
    expect(SERVER_AUTHORIZE_URL).toBe(AUTHORIZE);
    expect(
      buildServerAuthorizeUrl({
        app: "eticdocs",
        redirect_uri: "https://docs.etic-insa.com/api/v1/auth/callback",
        state: "abc",
      }),
    ).toBe(
      `${AUTHORIZE}?app=eticdocs&redirect_uri=https%3A%2F%2Fdocs.etic-insa.com%2Fapi%2Fv1%2Fauth%2Fcallback&state=abc`,
    );
    expect(buildServerAuthorizeUrl({ app: "a", redirect_uri: "https://x/cb" })).not.toContain(
      "state",
    );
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
