/**
 * Shared helpers for the email-OTP MFA flow.
 *
 * Codes are stored as HMAC-SHA256 hex digests using OTP_SIGNING_SECRET as the
 * key. Storing only the HMAC means a database leak cannot be replayed without
 * also leaking the function secret, and rotating the secret instantly
 * invalidates every in-flight code.
 *
 * Constant-time comparison is used so an attacker cannot extract the stored
 * hash one byte at a time via response-timing differences.
 */

const encoder = new TextEncoder();

function getSecret(): string {
  const s = Deno.env.get('OTP_SIGNING_SECRET');
  if (!s || s.length < 32) {
    throw new Error('OTP_SIGNING_SECRET is not configured (need >=32 hex chars).');
  }
  return s;
}

function bytesToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Generate a 6-digit numeric code with cryptographically-strong randomness.
 * Avoids modulo bias by rejecting values >= 1_000_000 in a 32-bit draw.
 */
export function generateCode(): string {
  const buf = new Uint32Array(1);
  // 4_294_967_296 / 1_000_000 = 4294 → reject values >= 4_294_000_000.
  let n: number;
  do {
    crypto.getRandomValues(buf);
    n = buf[0];
  } while (n >= 4_294_000_000);
  return String(n % 1_000_000).padStart(6, '0');
}

/**
 * HMAC-SHA256(code, OTP_SIGNING_SECRET) returned as lowercase hex.
 */
export async function hashCode(code: string): Promise<string> {
  const secret = getSecret();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(code));
  return bytesToHex(sig);
}

/**
 * Constant-time string compare. Both strings must be the same length;
 * different lengths return false but still walk the longer string so the
 * timing doesn't leak length differences.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < len; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}
