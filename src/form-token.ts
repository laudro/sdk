/**
 * Form token `t` (anti-spam timing check), version 2:
 * `<unix seconds>.<hex HMAC-SHA256(key = sha256 hex of the site secret, "laudro-form2:<unix>")>`.
 * Sign it on the site server when the form renders and put it in a hidden field. The API
 * refuses forms sent less than 3 seconds or more than 2 hours after this time.
 * The key is the hash of the secret, so the API can still check a form opened before a site
 * secret rotation during the 24 h overlap (it keeps only hashes of old secrets). Needs an API
 * that knows v2 (any API that answers `form_expired`). That API still accepts the older
 * `rb-form:` and `laudro-form:` tokens, keyed by the raw secret.
 * WebCrypto only, so it runs in Node, edge and server components.
 */
export async function signFormToken(secret: string, now: Date = new Date()): Promise<string> {
  if (!secret) throw new Error("signFormToken: secret is required");
  const unix = Math.floor(now.getTime() / 1000);
  return `${unix}.${await hmacHex(await sha256Hex(secret), `laudro-form2:${unix}`)}`;
}

/** Hex SHA-256 of a UTF-8 string. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(digest);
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
  return toHex(sig);
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
