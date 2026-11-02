import { useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Member } from "../types/api";
import { MemberSearchSelect } from "./MemberSearchSelect";

const list = vi.fn();
vi.mock("../api/members", () => ({
  membersApi: { list: (...args: unknown[]) => list(...args) },
}));

function member(id: string, first: string, last: string, email: string): Member {
  return {
    id,
    first_name: first,
    last_name: last,
    email,
    role: null,
    account_type: "person",
  } as unknown as Member;
}

const ADA = member("1", "Ada", "Lovelace", "ada@etic-insa.com");
const ALAN = member("2", "Alan", "Turing", "alan@etic-insa.com");

function Demo({ onChange }: { onChange: (m: Member | null) => void }) {
  const [value, setValue] = useState<Member | null>(null);
  // Un cache neuf par test : une recherche n'est pas resservie d'un test à l'autre.
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <MemberSearchSelect
        aria-label="Membre"
        value={value}
        onChange={(m) => {
          setValue(m);
          onChange(m);
        }}
      />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  list.mockReset();
  list.mockImplementation(async (params: { search?: string }) => ({
    items: [ADA, ALAN].filter(
      (m) => !params.search || m.last_name!.toLowerCase().includes(params.search.toLowerCase()),
    ),
    total: 2,
  }));
});
afterEach(cleanup);

describe("MemberSearchSelect", () => {
  it("cherche côté serveur les membres personnes actifs, triés par nom", async () => {
    const user = userEvent.setup();
    render(<Demo onChange={vi.fn()} />);

    await user.click(screen.getByRole("combobox", { name: "Membre" }));
    // Nom et e-mail dans chaque suggestion.
    expect(await screen.findByRole("option", { name: /Ada Lovelace/ })).toHaveTextContent(
      "ada@etic-insa.com",
    );
    expect(list).toHaveBeenLastCalledWith(
      {
        search: undefined,
        account_type: "person",
        status: "active",
        sort_by: "name",
        sort_dir: "asc",
        limit: 4,
        offset: 0,
      },
      expect.any(AbortSignal),
    );

    await user.type(screen.getByRole("combobox"), "tur");
    expect(await screen.findByRole("option", { name: /Alan Turing/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Ada Lovelace/ })).toBeNull();
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "tur" }),
      expect.any(AbortSignal),
    );
  });

  it("choisit un membre, l'affiche « Nom (e-mail) », puis l'efface", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Demo onChange={onChange} />);

    await user.click(screen.getByRole("combobox", { name: "Membre" }));
    await user.click(await screen.findByRole("option", { name: /Alan Turing/ }));
    expect(onChange).toHaveBeenLastCalledWith(ALAN);
    expect(screen.getByRole("combobox", { name: "Membre" })).toHaveValue(
      "Alan Turing (alan@etic-insa.com)",
    );

    await user.click(screen.getByRole("button", { name: "Effacer" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Membre" })).toHaveValue(""));
  });

  it("dit quand aucun membre ne correspond", async () => {
    const user = userEvent.setup();
    render(<Demo onChange={vi.fn()} />);

    await user.type(screen.getByRole("combobox", { name: "Membre" }), "zzz");
    expect(await screen.findByText("Aucun membre trouvé.")).toBeInTheDocument();
    expect(screen.queryByRole("option")).toBeNull();
  });
});
