import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { verifyTurnstile } from '../_shared/turnstile.ts';

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let body: { token?: string; action?: string };
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body.');
  }

  const remoteIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;

  try {
    await verifyTurnstile(body.token ?? '', remoteIp);
    return jsonResponse({ success: true, action: body.action ?? null });
  } catch (e) {
    return errorResponse((e as Error).message, 400);
  }
});
