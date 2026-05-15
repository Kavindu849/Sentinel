import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';

const Body = z.object({
  request_id: z.string().uuid(),
  copy_id: z.string().uuid(),
  due_days: z.number().int().min(1).max(90).default(14),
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
    return errorResponse('Only staff can issue copies.', 403);
  }

  const admin = supabaseAdmin();

  const { data: r, error: rErr } = await admin
    .from('borrow_requests')
    .select('id, status, member_id, library_item_id')
    .eq('id', parsed.request_id)
    .maybeSingle();
  if (rErr) return errorResponse(rErr.message, 500);
  if (!r) return errorResponse('Request not found.', 404);
  if (!['pending', 'approved'].includes(r.status)) {
    return errorResponse('Request is not in a state that allows issuing.', 409);
  }

  // Atomically claim the borrow request itself by flipping it to
  // 'fulfilled' *before* we touch the copy. If two staff members hit
  // issue-copy at the same time for the same request, only one of them
  // sees a non-empty `claimedReq` here — the other gets a 409 and we
  // never end up with two transactions referencing the same request.
  // Equally important: if the member raced staff with a self-cancel
  // (status -> 'cancelled'), this conditional update returns zero rows
  // and we honour the cancellation rather than silently overwriting it.
  const { data: claimedReq, error: claimReqErr } = await admin
    .from('borrow_requests')
    .update({
      status: 'fulfilled',
      reviewed_by: ctx.profile.id,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', r.id)
    .in('status', ['pending', 'approved'])
    .select('id');
  if (claimReqErr) return errorResponse(claimReqErr.message, 500);
  if (!claimedReq || claimedReq.length === 0) {
    return errorResponse('Request was already fulfilled or cancelled.', 409);
  }

  // Pre-flight: load the copy so we can validate ownership + library scope before
  // we attempt to claim it. We deliberately re-check status atomically below.
  const { data: c, error: cErr } = await admin
    .from('copies')
    .select('id, status, library_item_id, library_item:library_items(library_id)')
    .eq('id', parsed.copy_id)
    .maybeSingle();
  if (cErr) return errorResponse(cErr.message, 500);
  if (!c) return errorResponse('Copy not found.', 404);
  if (c.library_item_id !== r.library_item_id) {
    return errorResponse('Copy does not belong to this title.', 400);
  }

  const libraryId = (c as any).library_item?.library_id as string | undefined;
  if (ctx.profile.role !== 'system_admin' && ctx.profile.library_id !== libraryId) {
    return errorResponse('Library scope mismatch.', 403);
  }

  // Atomic claim: flip the copy from 'available' -> 'borrowed' in a single
  // statement. Postgres serialises this row update, so two concurrent issue-copy
  // calls cannot both succeed — the loser sees zero rows returned and we abort.
  // This is what closes the double-click / double-submit race that previously
  // produced two borrow_transactions for the same copy.
  const { data: claimed, error: claimErr } = await admin
    .from('copies')
    .update({ status: 'borrowed' })
    .eq('id', parsed.copy_id)
    .eq('status', 'available')
    .select('id');
  if (claimErr) return errorResponse(claimErr.message, 500);
  if (!claimed || claimed.length === 0) {
    return errorResponse('Copy is not available.', 409);
  }

  const dueAt = new Date();
  dueAt.setDate(dueAt.getDate() + parsed.due_days);

  const { data: tx, error: tErr } = await admin
    .from('borrow_transactions')
    .insert({
      borrow_request_id: r.id,
      member_id: r.member_id,
      copy_id: parsed.copy_id,
      issued_by: ctx.profile.id,
      due_at: dueAt.toISOString(),
      status: 'issued',
    })
    .select('id')
    .single();
  if (tErr) {
    // Roll back both prior claims so the system isn't left with a
    // 'fulfilled' borrow_request and a 'borrowed' copy that have no
    // matching borrow_transaction tying them together. Best-effort:
    // we already failed once, so we don't bubble these compensating
    // errors over the original message.
    await admin
      .from('copies')
      .update({ status: 'available' })
      .eq('id', parsed.copy_id)
      .eq('status', 'borrowed');
    await admin
      .from('borrow_requests')
      .update({ status: 'approved', reviewed_by: null, reviewed_at: null })
      .eq('id', r.id)
      .eq('status', 'fulfilled');
    return errorResponse(tErr.message, 500);
  }

  await audit({
    actor_id: ctx.profile.id,
    library_id: libraryId ?? null,
    action: 'copy_issued',
    table_name: 'borrow_transactions',
    record_id: tx.id,
    metadata: { copy_id: parsed.copy_id, member_id: r.member_id, due_at: dueAt.toISOString() },
  });

  return jsonResponse({ success: true, transaction_id: tx.id });
});
