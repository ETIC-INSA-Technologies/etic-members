import { useState } from "react";
import type { ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PositionSearchSelect } from "./PositionSearchSelect";

const POSITIONS = [
  { id: "p1", name: "Trésorier", code: "TRESO", pole: "bureau" },
  { id: "p2", name: "Responsable qualité", code: "RQ", pole: "qualite" },
  ...Array.from({ length: 10 }, (_, i) => ({
    id: `c${i}`,
    name: `Chargé d'affaires ${i}`,
    code: `CDA${i}`,
    pole: "commercial",
  })),
];

vi.mock("../api/positions", () => ({
  positionsApi: { list: async () => ({ items: POSITIONS, total: POSITIONS.length }) },
}));
vi.mock("../api/poles", () => ({
  polesApi: {
    list: async () => ({
      items: [
        { code: "bureau", name: "Bureau" },
        { code: "qualite", name: "Pôle Qualité" },
        { code: "commercial", name: "Développement commercial" },
      ],
    }),
  },
}));

afterEach(cleanup);

function Demo({ onChange }: { onChange: (id: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <PositionSearchSelect
      aria-label="Poste"
      value={value}
      onChange={(id) => {
        setValue(id);
        onChange(id);
      }}
    />
  );
}

function renderDemo(onChange = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<Demo onChange={onChange} />, { wrapper });
  return onChange;
}

describe("PositionSearchSelect", () => {
  it("propose huit postes au plus à l'ouverture, avec leur pôle", async () => {
    const user = userEvent.setup();
    renderDemo();
    await user.click(screen.getByRole("combobox", { name: "Poste" }));
    expect(await screen.findByRole("option", { name: /Trésorier/ })).toHaveTextContent("Bureau");
    expect(screen.getAllByRole("option")).toHaveLength(8);
  });

  it("filtre sans accents ni casse sur le nom, le code et le pôle", async () => {
    const user = userEvent.setup();
    renderDemo();
    const champ = screen.getByRole("combobox", { name: "Poste" });

    await user.type(champ, "tresor");
    expect(await screen.findByRole("option", { name: /Trésorier/ })).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(1);

    await user.clear(champ);
    await user.type(champ, "rq");
    expect(await screen.findByRole("option", { name: /Responsable qualité/ })).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(1);

    await user.clear(champ);
    await user.type(champ, "POLE QUALITE");
    expect(await screen.findByRole("option", { name: /Responsable qualité/ })).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("remonte l'identifiant du poste choisi, et une chaîne vide à l'effacement", async () => {
    const user = userEvent.setup();
    const onChange = renderDemo();
    await user.type(screen.getByRole("combobox", { name: "Poste" }), "treso");
    await user.click(await screen.findByRole("option", { name: /Trésorier/ }));
    expect(onChange).toHaveBeenLastCalledWith("p1");
    expect(screen.getByRole("combobox", { name: "Poste" })).toHaveValue("Trésorier");

    await user.click(screen.getByRole("button", { name: "Effacer" }));
    expect(onChange).toHaveBeenLastCalledWith("");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Poste" })).toHaveValue(""));
  });

  it("dit quand aucun poste ne correspond", async () => {
    const user = userEvent.setup();
    renderDemo();
    await user.type(screen.getByRole("combobox", { name: "Poste" }), "zzz");
    expect(await screen.findByText("Aucun poste trouvé.")).toBeInTheDocument();
  });
});
