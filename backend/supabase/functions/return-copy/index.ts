import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';

const Body = z.object({
  transaction_id: z.string().uuid(),
  lost: z.boolean().optional().default(false),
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
  if (!['staff', 'library_admin', 'system_admin'].includes(ctx.profile.role)) {
    return errorResponse('Only staff can return copies.', 403);
  }

  const admin = supabaseAdmin();

  const { data: tx, error: tErr } = await admin
    .from('borrow_transactions')
    .select('id, status, copy_id, copy:copies(library_item:library_items(library_id))')
    .eq('id', parsed.transaction_id)
    .maybeSingle();
  if (tErr) return errorResponse(tErr.message, 500);
  if (!tx) return errorResponse('Transaction not found.', 404);
  if (tx.status !== 'issued' && tx.status !== 'overdue') {
    return errorResponse('Transaction already finalized.', 409);
  }
  const libraryId = (tx as any).copy?.library_item?.library_id as string | undefined;
  if (ctx.profile.role !== 'system_admin' && ctx.profile.library_id !== libraryId) {
    return errorResponse('Library scope mismatch.', 403);
  }

  const newStatus = parsed.lost ? 'lost' : 'returned';
  // Atomically claim the transaction so two simultaneous return-copy
  // calls don't both succeed (which would re-stamp returned_by/returned_at
  // and could mis-flip a copy back to 'available' after a 'lost' decision).
  const { data: claimed, error: uErr } = await admin
    .from('borrow_transactions')
    .update({
      status: newStatus,
      returned_at: new Date().toISOString(),
      returned_by: ctx.profile.id,
    })
    .eq('id', tx.id)
    .in('status', ['issued', 'overdue'])
    .select('id');
  if (uErr) return errorResponse(uErr.message, 500);
  if (!claimed || claimed.length === 0) {
    return errorResponse('Transaction already finalized.', 409);
  }

  const { error: copyErr } = await admin
    .from('copies')
    .update({ status: parsed.lost ? 'lost' : 'available' })
    .eq('id', tx.copy_id);
  if (copyErr) {
    // Compensating roll-back: if we can't update the copy, undo the
    // transaction status change so a future retry can succeed instead of
    // leaving a half-applied state on disk.
    await admin
      .from('borrow_transactions')
      .update({ status: tx.status, returned_at: null, returned_by: null })
      .eq('id', tx.id)
      .eq('status', newStatus);
    return errorResponse(copyErr.message, 500);
  }

  await audit({
    actor_id: ctx.profile.id,
    library_id: libraryId ?? null,
    action: parsed.lost ? 'copy_lost' : 'copy_returned',
    table_name: 'borrow_transactions',
    record_id: tx.id,
    metadata: { copy_id: tx.copy_id },
  });

  return jsonResponse({ success: true });
});
