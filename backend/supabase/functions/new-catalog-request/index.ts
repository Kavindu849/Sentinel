import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive, ensureRole } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';

const Body = z.object({
  title: z.string().min(1),
  author: z.string().optional().nullable(),
  isbn: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let parsed;
  try { parsed = Body.parse(await req.json()); }
  catch (e) { return errorResponse(`Invalid input: ${(e as Error).message}`); }

  let ctx;
  try { ctx = await requireAuth(req); }
  catch (e) { return errorResponse((e as Error).message, 401); }
  try { ensureActive(ctx); ensureRole(ctx, ['member']); }
  catch (e) { return errorResponse((e as Error).message, 403); }

  if (!ctx.profile.library_id) return errorResponse('You are not associated with a library.');

  const admin = supabaseAdmin();
  const { data: row, error } = await admin
    .from('new_catalog_requests')
    .insert({
      member_id: ctx.profile.id,
      library_id: ctx.profile.library_id,
      title: parsed.title,
      author: parsed.author ?? null,
      isbn: parsed.isbn ?? null,
      notes: parsed.notes ?? null,
    })
    .select('id')
    .single();
  if (error) return errorResponse(error.message, 400);

  await audit({
    actor_id: ctx.profile.id,
    library_id: ctx.profile.library_id,
    action: 'new_catalog_request_submitted',
    table_name: 'new_catalog_requests',
    record_id: row.id,
    metadata: { title: parsed.title },
  });

  return jsonResponse({ success: true, id: row.id });
});
