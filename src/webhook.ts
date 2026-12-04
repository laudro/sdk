import { hmacHex } from "./form-token";

export const WEBHOOK_SIGNATURE_HEADER = "laudro-signature";
/** Old header name. Read when `laudro-signature` is absent, for backends that still send it. */
export const LEGACY_WEBHOOK_SIGNATURE_HEADER = "rb-signature";
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export type VerifyWebhookResult =
  | { ok: true; body: string }
  | { ok: false; reason: "missing_signature" | "bad_signature" | "expired" };

/**
 * Verify a `content.updated` webhook.
 * Header: `laudro-signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`.
 * The Laudro backend signs with the same scheme.
 */
export async function verifyWebhook(
  req: Request,
  secret: string,
  now: Date = new Date(),
): Promise<VerifyWebhookResult> {
  const header =
    req.headers.get(WEBHOOK_SIGNATURE_HEADER) ?? req.headers.get(LEGACY_WEBHOOK_SIGNATURE_HEADER);
  const body = await req.text();
  if (!header) return { ok: false, reason: "missing_signature" };
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(t) || !v1) return { ok: false, reason: "bad_signature" };
  if (Math.abs(now.getTime() / 1000 - t) > WEBHOOK_TOLERANCE_SECONDS) {
    return { ok: false, reason: "expired" };
  }
  const expected = await hmacHex(secret, `${t}.${body}`);
  return timingSafeEqualHex(expected, v1)
    ? { ok: true, body }
    : { ok: false, reason: "bad_signature" };
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
