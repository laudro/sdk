import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
// No server-only alias is needed here: core must not import it.
import { createClient, LaudroApiError, RbApiError, openNow, signFormToken } from "../src/core";

function mock() {
  const calls: { url: URL; init: Record<string, unknown> }[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), init: (init ?? {}) as Record<string, unknown> });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("core entry", () => {
  it("exports the shared surface", () => {
    expect(typeof openNow).toBe("function");
    expect(typeof signFormToken).toBe("function");
    expect(LaudroApiError.name).toBe("LaudroApiError");
  });

  it("signFormToken signs a v2 token keyed by the secret hash", async () => {
    // Fixed vector, shared with laudro/laudro apps/api/test/unit/form-token.test.ts
    // ("matches the fixed vector the SDK test uses"): both sides must sign alike.
    const secret = "lds_live_vector_secret_000000000000";
    const t = await signFormToken(secret, new Date(1_800_000_000_000));
    expect(t).toBe("1800000000.521a4375823664843f95535d6a786178f2caaf4c1dc17d12909b09e39b01bf73");
    const key = createHash("sha256").update(secret, "utf8").digest("hex");
    const expected = createHmac("sha256", key).update("laudro-form2:1800000000").digest("hex");
    expect(t).toBe(`1800000000.${expected}`);
  });

  it("no longer signs with the raw secret (v1)", async () => {
    const now = new Date("2026-11-16T10:00:00Z");
    const unix = Math.floor(now.getTime() / 1000);
    const t = await signFormToken("s3cret", now);
    for (const msg of [`rb-form:${unix}`, `laudro-form:${unix}`]) {
      expect(t).not.toBe(`${unix}.${createHmac("sha256", "s3cret").update(msg).digest("hex")}`);
    }
  });

  it("signFormToken needs a secret", async () => {
    await expect(signFormToken("")).rejects.toThrow(/secret is required/);
  });

  it("sends tagged GETs as plain fetch, without a next key", async () => {
    const m = mock();
    const rb = createClient({ apiUrl: "https://api.test/v1", secret: "rbs_test", fetch: m.fetch });
    await rb.menus();
    expect(m.calls[0]?.init).not.toHaveProperty("next");
    expect(m.calls[0]?.init).not.toHaveProperty("cache");
  });

  it("merges readInit for tagged GETs only", async () => {
    const m = mock();
    const seen: unknown[] = [];
    const rb = createClient({
      apiUrl: "https://api.test/v1",
      secret: "rbs_test",
      fetch: m.fetch,
      readInit: (ctx) => {
        seen.push(ctx);
        return { cache: "force-cache" };
      },
    });
    await rb.menus();
    await rb.withPreview("tok").menus();
    expect(m.calls[0]?.init.cache).toBe("force-cache");
    expect(m.calls[1]?.init.cache).toBe("no-store");
    expect(seen).toEqual([{ path: "/menus", tags: ["laudro:menus"], revalidate: 3600 }]);
  });
});

describe("deprecated aliases", () => {
  it("RbApiError is the same class as LaudroApiError", () => {
    expect(RbApiError).toBe(LaudroApiError);
    expect(new LaudroApiError(500, null)).toBeInstanceOf(RbApiError);
  });
});
