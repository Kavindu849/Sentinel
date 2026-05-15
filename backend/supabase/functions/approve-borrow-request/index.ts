import { z } from 'zod';
import { handleCors, jsonResponse, errorResponse } from '../_shared/cors.ts';
import { supabaseAdmin } from '../_shared/supabaseAdmin.ts';
import { requireAuth, ensureActive } from '../_shared/auth.ts';
import { audit } from '../_shared/audit.ts';
import { sendEmail } from '../_shared/email.ts';
import {
  renderBorrowApprovedEmail,
  renderBorrowRejectedEmail,
} from '../_shared/email-templates/index.ts';

const Body = z.object({
  request_id: z.string().uuid(),
  action: z.enum(['approve', 'reject']),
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
    return errorResponse('Only staff can review borrow requests.', 403);
  }

  const admin = supabaseAdmin();

  // Pull enough joined context to also build the notification email
  // without a separate round-trip: member name + user_id (for the auth
  // email lookup), book title/author, and the holding library's name.
  const { data: r, error: rErr } = await admin
    .from('borrow_requests')
    .select(`
      id, status, member_id, library_item_id,
      member:profiles!member_id(full_name, user_id),
      library_item:library_items(
        library_id,
        library:libraries(name),
        catalog_item:catalog_items(title, author)
      )
    `)
    .eq('id', parsed.request_id)
    .maybeSingle();
  if (rErr) return errorResponse(rErr.message, 500);
  if (!r) return errorResponse('Request not found.', 404);
  if (r.status !== 'pending') return errorResponse('Request already reviewed.');

  const libraryId = (r as any).library_item?.library_id as string | undefined;
  if (ctx.profile.role !== 'system_admin' && ctx.profile.library_id !== libraryId) {
    return errorResponse('This request is for a different library.', 403);
  }

  const status = parsed.action === 'approve' ? 'approved' : 'rejected';
  const { error: uErr } = await admin
    .from('borrow_requests')
    .update({
      status,
      reviewed_by: ctx.profile.id,
      reviewed_at: new Date().toISOString(),
      rejection_reason: parsed.action === 'reject' ? (parsed.rejection_reason ?? null) : null,
    })
    .eq('id', r.id);
  if (uErr) return errorResponse(uErr.message, 500);

  await audit({
    actor_id: ctx.profile.id,
    library_id: libraryId ?? null,
    action: parsed.action === 'approve' ? 'borrow_request_approved' : 'borrow_request_rejected',
    table_name: 'borrow_requests',
    record_id: r.id,
    metadata: { reason: parsed.rejection_reason ?? null },
  });

  // Notify the member. Fire-and-forget: a failed email shouldn't surface
  // as an error to the staff member, since the decision has committed.
  // The member's email lives on auth.users (members register via
  // Supabase auth), so we look it up via the admin client by user_id.
  try {
    const member = (r as any).member as
      | { full_name: string | null; user_id: string }
      | null;
    const libraryItem = (r as any).library_item as {
      library: { name: string } | null;
      catalog_item: { title: string; author: string | null } | null;
    } | null;

    if (member?.user_id) {
      const { data: userData } = await admin.auth.admin.getUserById(member.user_id);
      const memberEmail = userData?.user?.email ?? null;
      const title = libraryItem?.catalog_item?.title ?? 'requested item';
      const author = libraryItem?.catalog_item?.author ?? null;
      const libraryName = libraryItem?.library?.name ?? 'the library';

      if (memberEmail) {
        const built =
          parsed.action === 'approve'
            ? renderBorrowApprovedEmail({
                fullName: member.full_name,
                title,
                author,
                libraryName,
              })
            : renderBorrowRejectedEmail({
                fullName: member.full_name,
                title,
                author,
                libraryName,
                reason: parsed.rejection_reason ?? null,
              });
        await sendEmail({
          to: memberEmail,
          subject: built.subject,
          text: built.text,
          html: built.html,
        });
      }
    }
  } catch (e) {
    console.error(
      `[approve-borrow-request] failed to send ${parsed.action} email:`,
      (e as Error).message,
    );
  }

  return jsonResponse({ success: true });
});
