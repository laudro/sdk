import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createClient, verifyWebhook } from "../src";

function sigValue(body: string, secret: string, t: number) {
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

function signed(body: string, secret: string, t: number, header = "laudro-signature") {
  return new Request("https://site.test/api/laudro-webhook", {
    method: "POST",
    body,
    headers: { [header]: sigValue(body, secret, t) },
  });
}

describe("verifyWebhook", () => {
  const now = new Date("2026-11-16T10:00:00Z");
  const t = Math.floor(now.getTime() / 1000);

  it("accepts a valid signature", async () => {
    const res = await verifyWebhook(signed('{"a":1}', "s3cret", t), "s3cret", now);
    expect(res).toEqual({ ok: true, body: '{"a":1}' });
  });

  it("accepts the legacy rb-signature header alone", async () => {
    const res = await verifyWebhook(signed('{"a":1}', "s3cret", t, "rb-signature"), "s3cret", now);
    expect(res).toEqual({ ok: true, body: '{"a":1}' });
  });

  it("prefers laudro-signature over rb-signature when both are present", async () => {
    const good = sigValue("{}", "s3cret", t);
    const bad = sigValue("{}", "other", t);
    const both = (a: string, b: string) =>
      new Request("https://site.test/api/laudro-webhook", {
        method: "POST",
        body: "{}",
        headers: { "laudro-signature": a, "rb-signature": b },
      });
    expect((await verifyWebhook(both(good, bad), "s3cret", now)).ok).toBe(true);
    expect((await verifyWebhook(both(bad, good), "s3cret", now)).ok).toBe(false);
  });

  it("rejects a wrong secret and an old time stamp", async () => {
    expect((await verifyWebhook(signed("{}", "other", t), "s3cret", now)).ok).toBe(false);
    const old = await verifyWebhook(signed("{}", "s3cret", t - 301), "s3cret", now);
    expect(old).toEqual({ ok: false, reason: "expired" });
  });
});

describe("createClient", () => {
  it("sends the bearer secret", async () => {
    let auth: string | null = null;
    const rb = createClient({
      apiUrl: "https://api.test/v1/",
      secret: "rbs_test",
      fetch: async (_url, init) => {
        auth = new Headers(init?.headers).get("authorization");
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    await expect(rb.request("/site")).resolves.toEqual({ ok: true });
    expect(auth).toBe("Bearer rbs_test");
  });
});
