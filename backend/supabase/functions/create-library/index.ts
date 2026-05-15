import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureRole, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';

// Treat empty strings from the modal form as "not provided". The frontend
// uses controlled <input> elements that submit '' rather than null when the
// user leaves a field blank; the previous schema rejected those because
// `z.string().email()` fails on an empty string. Coerce to null first so
// the optional chain wins.
const optionalString = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((v) => (v == null || v === '' ? null : v));

const Body = z.object({
  name: z.string().min(1),
  city: optionalString,
  address: optionalString,
  contact_email: optionalString.refine(
    (v) => v === null || /.+@.+\..+/.test(v),
    { message: 'Invalid email address.' },
  ),
  contact_phone: optionalString,
  operating_hours: optionalString,
  description: optionalString,
});

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let parsed;
  try { parsed = Body.parse(await req.json()); }
  catch (e) { return errorResponse(`Invalid input: ${(e as Error).message}`); }

  let ctx;
  try {
    ctx = await requireAuth(req);
    ensureActive(ctx);
  } catch (e) { return errorResponse((e as Error).message, 401); }

  try { ensureRole(ctx, ['system_admin']); }
  catch (e) { return errorResponse((e as Error).message, 403); }

  const admin = supabaseAdmin();
  const { data, error } = await admin
    .from('libraries')
    .insert(parsed)
    .select('id')
    .single();
  if (error) return errorResponse(error.message, 400);

  await audit({
    actor_id: ctx.profile.id,
    library_id: data.id,
    action: 'library_created',
    table_name: 'libraries',
    record_id: data.id,
    metadata: { name: parsed.name },
  });

  return jsonResponse({ success: true, id: data.id });
});
