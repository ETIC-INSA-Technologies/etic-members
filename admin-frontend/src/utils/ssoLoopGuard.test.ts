import { beforeEach, describe, expect, it } from "vitest";
import { clearAuthorizeAttempts, registerAuthorizeAttempt } from "./ssoLoopGuard";

beforeEach(() => {
  sessionStorage.clear();
});

describe("registerAuthorizeAttempt", () => {
  it("laisse passer un aller simple", () => {
    expect(registerAuthorizeAttempt("eticdocs", 1_000)).toBe(false);
  });

  it("arrête le va-et-vient au troisième passage rapproché", () => {
    expect(registerAuthorizeAttempt("eticdocs", 1_000)).toBe(false);
    expect(registerAuthorizeAttempt("eticdocs", 1_400)).toBe(false);
    expect(registerAuthorizeAttempt("eticdocs", 1_800)).toBe(true);
  });

  it("ne compte pas ensemble deux passages espacés : une reconnexion plus tard est normale", () => {
    registerAuthorizeAttempt("eticdocs", 1_000);
    registerAuthorizeAttempt("eticdocs", 1_400);
    expect(registerAuthorizeAttempt("eticdocs", 1_000 + 10_001)).toBe(false);
  });

  it("repart de zéro quand la cible change : deux satellites ne forment pas une boucle", () => {
    registerAuthorizeAttempt("eticdocs", 1_000);
    registerAuthorizeAttempt("eticdocs", 1_100);
    expect(registerAuthorizeAttempt("eticvote", 1_200)).toBe(false);
    expect(registerAuthorizeAttempt("eticvote", 1_300)).toBe(false);
  });

  it("clearAuthorizeAttempts permet de réessayer aussitôt", () => {
    registerAuthorizeAttempt("eticdocs", 1_000);
    registerAuthorizeAttempt("eticdocs", 1_100);
    clearAuthorizeAttempts();
    expect(registerAuthorizeAttempt("eticdocs", 1_200)).toBe(false);
  });
});
