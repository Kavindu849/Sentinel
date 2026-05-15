import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';
import { sendEmail } from '../_shared/email.ts';
import { renderMembershipApprovedEmail } from '../_shared/email-templates/index.ts';

const Body = z.object({ request_id: z.string().uuid() });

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
    // A profile that's been disabled (status != 1) shouldn't be able to
    // approve memberships even if they still hold a valid JWT — otherwise
    // a former staff account whose token hasn't expired could keep
    // mutating other users' membership state.
    ensureActive(ctx);
  } catch (e) { return errorResponse((e as Error).message, 401); }

  const admin = supabaseAdmin();

  const { data: r, error: rErr } = await admin
    .from('membership_requests')
    .select('id, status, applicant_user_id, applicant_email, applicant_full_name, library_id')
    .eq('id', parsed.request_id)
    .maybeSingle();
  if (rErr) return errorResponse(rErr.message, 500);
  if (!r) return errorResponse('Request not found.', 404);
  if (r.status !== 'pending') return errorResponse('Request already reviewed.');

  const isOfficer = ctx.profile.is_membership_officer
    && ['staff', 'library_admin'].includes(ctx.profile.role)
    && ctx.profile.library_id === r.library_id;
  const isLibAdmin = ctx.profile.role === 'library_admin' && ctx.profile.library_id === r.library_id;
  const isSysAdmin = ctx.profile.role === 'system_admin';
  if (!isOfficer && !isLibAdmin && !isSysAdmin) {
    return errorResponse('You are not authorized to approve memberships in this library.', 403);
  }

  // Activate the profile (status=1). Trigger generates the access_code.
  const { error: pErr } = await admin
    .from('profiles')
    .update({ status: 1 })
    .eq('user_id', r.applicant_user_id);
  if (pErr) return errorResponse(`Failed to activate profile: ${pErr.message}`, 500);

  const { error: uErr } = await admin
    .from('membership_requests')
    .update({ status: 'approved', reviewed_by: ctx.profile.id, reviewed_at: new Date().toISOString() })
    .eq('id', r.id);
  if (uErr) return errorResponse(uErr.message, 500);

  // Pull access_code for the email body / response.
  const { data: prof } = await admin
    .from('profiles')
    .select('access_code')
    .eq('user_id', r.applicant_user_id)
    .maybeSingle();

  // Look up the library name so the welcome email can address the
  // applicant by their actual library, not a generic placeholder.
  const { data: lib } = await admin
    .from('libraries')
    .select('name')
    .eq('id', r.library_id)
    .maybeSingle();
  const libraryName = lib?.name ?? 'Municipal Library';

  await audit({
    actor_id: ctx.profile.id,
    library_id: r.library_id,
    action: 'membership_approved',
    table_name: 'membership_requests',
    record_id: r.id,
    // NOTE: deliberately not logging access_code here. The access code is a
    // shared secret used to identify members at the desk; if it leaks via
    // audit_logs (which has broader read access than profiles), an attacker
    // could impersonate the member.
    metadata: { applicant_email: r.applicant_email },
  });

  // Notify the applicant. Fire-and-forget: SMTP failure shouldn't block
  // the staff response, since the activation has already committed and
  // the audit log captures intent.
  try {
    const { subject, text, html } = renderMembershipApprovedEmail({
      fullName: r.applicant_full_name,
      libraryName,
      accessCode: prof?.access_code ?? null,
    });
    await sendEmail({ to: r.applicant_email, subject, text, html });
  } catch (e) {
    console.error('[approve-membership] failed to send approval email:', (e as Error).message);
  }

  return jsonResponse({ success: true, access_code: prof?.access_code ?? null });
});
