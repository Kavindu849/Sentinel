import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';
import { sendEmail } from '../_shared/email.ts';
import { renderCatalogSuggestionRejectedEmail } from '../_shared/email-templates/index.ts';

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
    ensureActive(ctx);
  } catch (e) { return errorResponse((e as Error).message, 401); }
  if (!['staff', 'library_admin', 'system_admin'].includes(ctx.profile.role)) {
    return errorResponse('Only staff can review catalog suggestions.', 403);
  }

  const admin = supabaseAdmin();

  // Pull the suggestion plus enough joined context to send a notification
  // email in a single round-trip: the requesting member's display info and
  // the library's name.
  const { data: r, error: rErr } = await admin
    .from('new_catalog_requests')
    .select(`
      id, status, library_id, title, author,
      member:profiles!member_id(full_name, user_id),
      library:libraries(name)
    `)
    .eq('id', parsed.request_id)
    .maybeSingle();
  if (rErr) return errorResponse(rErr.message, 500);
  if (!r) return errorResponse('Suggestion not found.', 404);
  if (r.status !== 'pending') return errorResponse('Suggestion already reviewed.');

  if (ctx.profile.role !== 'system_admin' && ctx.profile.library_id !== r.library_id) {
    return errorResponse('Library scope mismatch.', 403);
  }

  // Conditional update: only flip the row if it's still pending. Mirrors
  // approve-new-catalog-request so two concurrent reviewers can't both
  // succeed (one approving and one rejecting the same suggestion would
  // otherwise produce a confusing audit trail with both actions logged).
  const { data: claimed, error: uErr } = await admin
    .from('new_catalog_requests')
    .update({
      status: 'rejected',
      reviewed_by: ctx.profile.id,
      reviewed_at: new Date().toISOString(),
      rejection_reason: parsed.rejection_reason ?? null,
    })
    .eq('id', r.id)
    .eq('status', 'pending')
    .select('id');
  if (uErr) return errorResponse(uErr.message, 500);
  if (!claimed || claimed.length === 0) {
    return errorResponse('Suggestion was already reviewed.', 409);
  }

  await audit({
    actor_id: ctx.profile.id,
    library_id: r.library_id,
    action: 'new_catalog_request_rejected',
    table_name: 'new_catalog_requests',
    record_id: r.id,
    metadata: { reason: parsed.rejection_reason ?? null },
  });

  // Notify the member who suggested the title. Fire-and-forget: an SMTP
  // outage must not roll back the rejection, since the audit log already
  // captures intent.
  try {
    const member = (r as any).member as
      | { full_name: string | null; user_id: string }
      | null;
    const libraryName = (r as any).library?.name ?? 'Municipal Library';
    if (member?.user_id) {
      const { data: userData } = await admin.auth.admin.getUserById(member.user_id);
      const memberEmail = userData?.user?.email ?? null;
      if (memberEmail) {
        const { subject, text, html } = renderCatalogSuggestionRejectedEmail({
          fullName: member.full_name,
          title: (r as any).title,
          author: (r as any).author ?? null,
          libraryName,
          reason: parsed.rejection_reason ?? null,
        });
        await sendEmail({ to: memberEmail, subject, text, html });
      }
    }
  } catch (e) {
    console.error(
      '[reject-new-catalog-request] failed to send rejection email:',
      (e as Error).message,
    );
  }

  return jsonResponse({ success: true });
});
