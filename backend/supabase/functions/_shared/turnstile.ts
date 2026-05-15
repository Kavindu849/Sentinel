/**
 * Verify a Cloudflare Turnstile token server-side.
 * Throws an Error if the token is missing/invalid.
 */
export async function verifyTurnstile(token: string, remoteIp?: string | null): Promise<void> {
  const secret = Deno.env.get('TURNSTILE_SECRET_KEY');
  if (!secret) {
    // In dev, allow bypass with a clear warning.
    console.warn('[turnstile] TURNSTILE_SECRET_KEY not set; skipping verification.');
    return;
  }
  if (!token) throw new Error('Bot-protection challenge missing.');

  const params = new URLSearchParams();
  params.append('secret', secret);
  params.append('response', token);
  if (remoteIp) params.append('remoteip', remoteIp);

  const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const body = (await resp.json()) as { success: boolean; 'error-codes'?: string[] };
  if (!body.success) {
    const codes = body['error-codes']?.join(', ') ?? 'unknown';
    throw new Error(`Bot-protection check failed (${codes}).`);
  }
}
