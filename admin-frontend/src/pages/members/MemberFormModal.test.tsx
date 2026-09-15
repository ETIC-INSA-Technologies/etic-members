import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemberFormModal } from "./MemberFormModal";
import type { MemberDetail } from "../../types/api";

afterEach(cleanup);

const noop = vi.fn();

describe("MemberFormModal", () => {
  it("à la création, replie contact, intégrations et notes derrière « Plus de champs »", () => {
    render(<MemberFormModal mode="create" busy={false} error={null} onSubmit={noop} onClose={noop} />);
    const more = screen.getByText(/Plus de champs/).closest("details");
    expect(more).not.toBeNull();
    expect(more).not.toHaveAttribute("open");
    expect(more).toContainElement(screen.getByLabelText("Date de naissance"));
    expect(more).not.toContainElement(screen.getByLabelText(/E-mail/));
  });

  it("à l'édition, montre toutes les sections et le statut en clair", () => {
    const initial = {
      id: "m1",
      email: "ada.lovelace@etic-insa.com",
      account_type: "person",
      status: "alumni",
      gender: null,
      first_name: "Ada",
      last_name: "Lovelace",
      phone: null,
      birth_date: null,
      role: null,
      hubspot_id: null,
      slack_id: null,
      notes: null,
    } as unknown as MemberDetail;
    render(
      <MemberFormModal mode="edit" initial={initial} busy={false} error={null} onSubmit={noop} onClose={noop} />,
    );
    expect(document.querySelector("details.form-more")).toBeNull();
    expect(screen.getByLabelText("Date de naissance")).toBeVisible();
    expect(screen.getByRole("option", { name: "Alumni" })).toBeInTheDocument();
  });
});
