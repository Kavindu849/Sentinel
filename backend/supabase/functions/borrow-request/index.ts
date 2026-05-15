import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive, ensureRole } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';

const Body = z.object({ library_item_id: z.string().uuid() });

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

  const admin = supabaseAdmin();

  // Confirm the item exists and has at least one available copy.
  const { data: li, error: liErr } = await admin
    .from('library_items')
    .select('id, library_id, copies(id, status)')
    .eq('id', parsed.library_item_id)
    .maybeSingle();
  if (liErr) return errorResponse(liErr.message, 500);
  if (!li) return errorResponse('Item not found.', 404);

  const available = (li.copies ?? []).some((c: { status: string }) => c.status === 'available');
  if (!available) return errorResponse('No available copies.', 409);

  // Block duplicate pending requests for the same item.
  const { data: dup } = await admin
    .from('borrow_requests')
    .select('id')
    .eq('member_id', ctx.profile.id)
    .eq('library_item_id', parsed.library_item_id)
    .eq('status', 'pending')
    .maybeSingle();
  if (dup) return errorResponse('You already have a pending request for this item.', 409);

  const { data: ins, error: insErr } = await admin
    .from('borrow_requests')
    .insert({
      member_id: ctx.profile.id,
      library_item_id: parsed.library_item_id,
      status: 'pending',
    })
    .select('id')
    .single();
  if (insErr) return errorResponse(insErr.message, 400);

  await audit({
    actor_id: ctx.profile.id,
    library_id: li.library_id,
    action: 'borrow_request_submitted',
    table_name: 'borrow_requests',
    record_id: ins.id,
    metadata: { library_item_id: parsed.library_item_id },
  });

  return jsonResponse({ success: true, id: ins.id });
});
