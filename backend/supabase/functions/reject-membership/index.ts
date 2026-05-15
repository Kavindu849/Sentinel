import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';
import { sendEmail } from '../_shared/email.ts';
import { renderMembershipRejectedEmail } from '../_shared/email-templates/index.ts';

const Body = z.object({
  request_id: z.string().uuid(),
  rejection_reason: z.string().optional().nullable(),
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
    // Disabled (status != 1) staff shouldn't be able to reject membership
    // requests with a still-valid JWT.
    ensureActive(ctx);
  } catch (e) { return errorResponse((e as Error).message, 401); }

  const admin = supabaseAdmin();

  const { data: r, error: rErr } = await admin
    .from('membership_requests')
    .select('id, status, library_id, applicant_email, applicant_full_name')
    .eq('id', parsed.request_id)
    .maybeSingle();
  if (rErr) return errorResponse(rErr.message, 500);
  if (!r) return errorResponse('Request not found.', 404);
  if (r.status !== 'pending') return errorResponse('Request already reviewed.');

  const allowed =
    ctx.profile.role === 'system_admin' ||
    (ctx.profile.role === 'library_admin' && ctx.profile.library_id === r.library_id) ||
    (ctx.profile.is_membership_officer
      && ['staff', 'library_admin'].includes(ctx.profile.role)
      && ctx.profile.library_id === r.library_id);
  if (!allowed) return errorResponse('Not authorized.', 403);

  const { error: uErr } = await admin
    .from('membership_requests')
    .update({
      status: 'rejected',
      reviewed_by: ctx.profile.id,
      reviewed_at: new Date().toISOString(),
      rejection_reason: parsed.rejection_reason ?? null,
    })
    .eq('id', r.id);
  if (uErr) return errorResponse(uErr.message, 500);

  // Look up the library name for the email body.
  const { data: lib } = await admin
    .from('libraries')
    .select('name')
    .eq('id', r.library_id)
    .maybeSingle();
  const libraryName = lib?.name ?? 'Municipal Library';

  await audit({
    actor_id: ctx.profile.id,
    library_id: r.library_id,
    action: 'membership_rejected',
    table_name: 'membership_requests',
    record_id: r.id,
    metadata: { applicant_email: r.applicant_email, reason: parsed.rejection_reason ?? null },
  });

  // Notify the applicant. Fire-and-forget: SMTP failure shouldn't block
  // the staff response, since the rejection has already committed.
  try {
    const { subject, text, html } = renderMembershipRejectedEmail({
      fullName: r.applicant_full_name,
      libraryName,
      reason: parsed.rejection_reason ?? null,
    });
    await sendEmail({ to: r.applicant_email, subject, text, html });
  } catch (e) {
    console.error('[reject-membership] failed to send rejection email:', (e as Error).message);
  }

  return jsonResponse({ success: true });
});
