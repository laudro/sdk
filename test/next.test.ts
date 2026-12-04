import { describe, expect, it } from "vitest";
import { createClient } from "../src/next";

describe("next entry", () => {
  it("adds next.tags and the default revalidate to tagged GETs", async () => {
    const calls: RequestInit[] = [];
    const fetch = (async (_u: string | URL, init?: RequestInit) => {
      calls.push(init ?? {});
      return new Response("{}", { status: 200 });
    }) as typeof globalThis.fetch;
    await createClient({ apiUrl: "https://api.test/v1", secret: "s", fetch }).menus();
    expect(calls[0]).toMatchObject({ next: { tags: ["laudro:menus"], revalidate: 3600 } });
  });
});
