/**
 * Form token `t` (anti-spam timing check).
 * `<unix seconds>.<hex HMAC-SHA256(site secret, "rb-form:<unix>")>`.
 * Sign it on the site server when the form renders and put it in a hidden field. The API
 * drops forms sent less than 3 seconds or more than 2 hours after this time.
 * Still signs the legacy `rb-form:` string so a rollback to a pre-rename API keeps working (the new
 * API accepts both). Switch to `laudro-form:` in a later release.
 * WebCrypto only, so it runs in Node, edge and server components.
 */
export async function signFormToken(secret: string, now: Date = new Date()): Promise<string> {
  if (!secret) throw new Error("signFormToken: secret is required");
  const unix = Math.floor(now.getTime() / 1000);
  return `${unix}.${await hmacHex(secret, `rb-form:${unix}`)}`;
}

export async function hmacHex(secret: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}
