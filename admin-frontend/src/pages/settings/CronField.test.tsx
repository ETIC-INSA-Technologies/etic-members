import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CronField } from "./CronField";

afterEach(cleanup);

function renderField(value: string, onChange = vi.fn()) {
  render(
    <CronField idPrefix="db-cron" value={value} defaultValue="0 3 * * 0" onChange={onChange} />,
  );
  return onChange;
}

describe("CronField", () => {
  it("marque le préréglage correspondant et replie l'expression", () => {
    render(
      <CronField idPrefix="db-cron" value="0 3 * * 0" defaultValue="0 3 * * 0" onChange={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Hebdomadaire" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Quotidien" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: /Tous les dimanches/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByLabelText("Expression CRON")).not.toBeInTheDocument();
  });

  it("ouvre l'expression quand la valeur ne correspond à aucun préréglage", () => {
    render(
      <CronField idPrefix="db-cron" value="15 2 * * 3" defaultValue="0 3 * * 0" onChange={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: /Expression CRON/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByLabelText("Expression CRON")).toHaveValue("15 2 * * 3");
    // Aucun préréglage n'est actif : la cadence est libre.
    for (const name of ["Quotidien", "Hebdomadaire", "Mensuel"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "false");
    }
  });

  it("remonte l'expression du préréglage choisi", () => {
    const onChange = renderField("0 3 * * 0");
    fireEvent.click(screen.getByRole("button", { name: "Mensuel" }));
    expect(onChange).toHaveBeenCalledWith("0 3 1 * *");
  });
});
