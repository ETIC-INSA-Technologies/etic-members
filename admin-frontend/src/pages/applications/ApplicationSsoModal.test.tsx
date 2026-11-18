import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApplicationSsoModal } from "./ApplicationSsoModal";
import type { Application } from "../../types/api";

afterEach(cleanup);

const APP = {
  id: "a1",
  code: "docs",
  name: "Docs",
  sso_enabled: true,
  redirect_uris: ["https://docs.etic-insa.com/cb"],
} as unknown as Application;

describe("ApplicationSsoModal", () => {
  it("Échap ferme sans confirmation, même après une saisie", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ApplicationSsoModal application={APP} onSubmit={vi.fn()} onClose={onClose} />);
    const urls = await screen.findByRole("textbox", { name: /URLs de retour SSO/ });
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement),
    );
    await user.type(urls, "x");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
