import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABELS, auditActionLabel } from "./auditActions";

describe("auditActionLabel", () => {
  it("traduit un code connu", () => {
    expect(auditActionLabel("member.created")).toBe("Membre créé");
    expect(auditActionLabel("member.membership_form.deleted")).toBe("Bulletin d'adhésion supprimé");
  });

  it("déduit un libellé d'un code inconnu dont le verbe est connu", () => {
    expect(auditActionLabel("badge.deleted")).toBe("Suppression — badge");
    expect(auditActionLabel("member.avatar.updated")).toBe("Modification — member.avatar");
  });

  it("rend le code tel quel quand rien ne s'applique", () => {
    expect(auditActionLabel("badge.exploded")).toBe("badge.exploded");
    expect(auditActionLabel("nothing")).toBe("nothing");
    expect(auditActionLabel(".created")).toBe(".created");
  });

  it("n'a que des libellés non vides", () => {
    for (const label of Object.values(AUDIT_ACTION_LABELS)) expect(label.trim()).not.toBe("");
  });
});
