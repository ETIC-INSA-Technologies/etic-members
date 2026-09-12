import { describe, expect, it } from "vitest";
import { buildServerAuthorizeUrl, isSsoResumeUrl, readSsoResume, SERVER_AUTHORIZE_URL } from "./ssoResume";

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

  it("accepts a resume URL only on the exact origin and path", () => {
    expect(isSsoResumeUrl(`${AUTHORIZE}?app=eticdocs&_sso_attempt=1`)).toBe(true);
    expect(isSsoResumeUrl(AUTHORIZE)).toBe(true);
    // Another host, another path, a subpath, a scheme trick, a relative URL: all refused.
    expect(isSsoResumeUrl("https://evil.example.com/api/v1/auth/sso/authorize")).toBe(false);
    expect(isSsoResumeUrl("http://localhost:8000/api/v1/me")).toBe(false);
    expect(isSsoResumeUrl(`${AUTHORIZE}/../me`)).toBe(false);
    expect(isSsoResumeUrl("http://localhost:8001/api/v1/auth/sso/authorize")).toBe(false);
    expect(isSsoResumeUrl("javascript:alert(1)")).toBe(false);
    expect(isSsoResumeUrl("/api/v1/auth/sso/authorize")).toBe(false);
    expect(isSsoResumeUrl("")).toBe(false);
    expect(isSsoResumeUrl(null)).toBe(false);
  });

  it("reads the validated resume parameter from a query string", () => {
    const resume = `${AUTHORIZE}?app=eticdocs&state=x&_sso_attempt=1`;
    expect(readSsoResume(`?resume=${encodeURIComponent(resume)}`)).toBe(resume);
    expect(readSsoResume("?resume=https%3A%2F%2Fevil.example.com%2F")).toBeNull();
    expect(readSsoResume("")).toBeNull();
  });
});
