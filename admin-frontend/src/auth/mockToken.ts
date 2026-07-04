/**
 * Builds a mock bearer token for local development against a backend running
 * with AUTH_MODE=mock (ARCHITECTURE.md §6): "accept a bearer token that is a
 * plain JSON/JWT-like payload with sub/email for local dev & tests". We
 * shape it as a 3-part JWT-like string (header.payload.signature) with a
 * dummy signature so it's visually familiar and safe to log (no real
 * secret/signature is ever involved).
 */

export interface MockIdentity {
  sub: string;
  email: string;
  email_verified?: boolean;
  given_name?: string;
  family_name?: string;
  name?: string;
}

function base64UrlEncodeString(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function buildMockToken(identity: MockIdentity): string {
  const header = { alg: "none", typ: "MOCK" };
  const payload = {
    ...identity,
    email_verified: identity.email_verified ?? true,
    iss: "mock",
    aud: "mock",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 8,
  };
  return [
    base64UrlEncodeString(JSON.stringify(header)),
    base64UrlEncodeString(JSON.stringify(payload)),
    "mock-signature",
  ].join(".");
}
